import { z } from 'zod';
import type { AiPlanResponse, AiScheduleProposalItem, MediaItem } from '../../shared/types.ts';
import { getChannelLocalClock } from './timeUtils.ts';

const GEMINI_MODEL = 'gemini-2.5-flash';

const RawProposalItemSchema = z.object({
  title: z.string().trim().min(1).max(120),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
  targetType: z.enum(['item', 'playlist']),
  mediaId: z.string().trim().max(128).nullable().optional().default(null),
  durationMin: z.number().int().min(1).max(1440).nullable().optional().default(null),
  reason: z.string().trim().max(200).optional(),
});

const RawGeminiScheduleResponseSchema = z.object({
  summary: z.string().trim().max(400).optional().default('Propuesta de parrilla generada.'),
  blocks: z.array(RawProposalItemSchema).max(30),
});

export interface PlanScheduleOptions {
  apiKey: string;
  instruction: string;
  timezone: string;
  enabledContents: MediaItem[];
  fetchImpl?: typeof fetch;
}

export async function planScheduleWithGemini(
  options: PlanScheduleOptions
): Promise<AiPlanResponse> {
  const { apiKey, instruction, timezone, enabledContents } = options;
  const fetchFn = options.fetchImpl || fetch;

  if (!apiKey.trim()) {
    throw new Error('No hay una clave GEMINI_API_KEY configurada en el servidor.');
  }
  if (enabledContents.length === 0) {
    throw new Error('Debes tener al menos un contenido activo en la biblioteca para planificar con IA.');
  }

  const localNow = getChannelLocalClock(timezone);
  const catalogSummary = enabledContents.map((c) => ({
    mediaId: c.id,
    title: c.title,
    durationSec: c.durationSec,
    isLiveSource: c.isLiveSource,
  }));

  const systemPrompt = [
    'Eres un programador de televisión para MI CANAL TV.',
    'Debes devolver ÚNICAMENTE un objeto JSON válido con la estructura:',
    '{ "summary": "Resumen breve en español", "blocks": [ { "title": "...", "date": "YYYY-MM-DD", "startTime": "HH:MM", "targetType": "item" | "playlist", "mediaId": "id_exacto_o_null", "durationMin": 30, "reason": "..." } ] }',
    'REGLAS ESTRICTAS:',
    '- Usa EXCLUSIVAMENTE los mediaId del catálogo proporcionado cuando targetType sea "item".',
    '- Si targetType es "playlist", mediaId debe ser null.',
    '- JAMÁS inventes mediaId inexistentes ni enlaces externos.',
    `- Fecha local actual del canal (${timezone}): ${localNow.date}, hora actual: ${localNow.hhmm}.`,
    '- Responde todo en español.',
  ].join('\n');

  const userPayload = JSON.stringify({
    instruccion: instruction.slice(0, 600),
    fechaLocalCanal: localNow.date,
    horaLocalCanal: localNow.hhmm,
    zonaHoraria: timezone,
    catalogoActivo: catalogSummary,
  });

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(
    apiKey.trim()
  )}`;

  const resp = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'aistudio-build',
    },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPayload }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    }),
    signal: AbortSignal.timeout(20000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `Gemini API devolvió HTTP ${resp.status}${errText ? `: ${errText.slice(0, 160)}` : ''}`
    );
  }

  const rawEnvelope = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };

  const textOutput = rawEnvelope.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  if (!textOutput) {
    throw new Error('Gemini no devolvió una respuesta JSON utilizable.');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(textOutput);
  } catch {
    throw new Error('La respuesta de Gemini no es un JSON válido.');
  }

  const validated = RawGeminiScheduleResponseSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new Error(
      `La propuesta de Gemini no cumple el formato esperado: ${validated.error.issues[0]?.message || 'inválido'}`
    );
  }

  // Strict anti-hallucination filter: verify every item mediaId exists in active catalog
  const validMediaIds = new Set(enabledContents.map((c) => c.id));
  const acceptedBlocks: AiScheduleProposalItem[] = [];
  let discardedCount = 0;

  for (const blk of validated.data.blocks) {
    if (blk.targetType === 'item') {
      if (!blk.mediaId || !validMediaIds.has(blk.mediaId)) {
        discardedCount++;
        continue;
      }
      acceptedBlocks.push({
        title: blk.title,
        date: blk.date,
        startTime: blk.startTime,
        targetType: 'item',
        mediaId: blk.mediaId,
        durationMin: blk.durationMin ?? null,
        reason: blk.reason,
      });
    } else {
      acceptedBlocks.push({
        title: blk.title,
        date: blk.date,
        startTime: blk.startTime,
        targetType: 'playlist',
        mediaId: null,
        durationMin: blk.durationMin ?? null,
        reason: blk.reason,
      });
    }
  }

  return {
    summary: validated.data.summary,
    model: GEMINI_MODEL,
    blocks: acceptedBlocks,
    discardedCount,
  };
}
