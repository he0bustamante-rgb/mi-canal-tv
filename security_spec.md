# Especificación de Seguridad Firestore — MI CANAL TV (Canal Único Privado)

## 1. Invariantes de Datos
1. Todo documento en `/channel/{channelId}` y sus subcolecciones (`/contents/{mediaId}`, `/schedule/{blockId}`) pertenece a un único propietario autenticado con correo verificado (`ownerUid == request.auth.uid && request.auth.token.email_verified == true`).
2. Solo se permite un único canal privado (`channelId == 'primary'`), evitando la creación de múltiples canales comerciales.
3. No se permiten enlaces de YouTube ni Facebook ni esquemas no HTTP(S) (`javascript:`, `file:`, `data:`) en respaldos de medios por URL.
4. Ninguna escritura puede inyectar campos ocultos (`hasOnly`) ni falsificar marcas temporales (`createdAt == request.time`, `updatedAt == request.time`).
5. Toda subcolección valida la existencia y propiedad del documento padre `/channel/primary` (`ownsChannel`) antes de permitir lecturas o escrituras.

## 2. Payloads Adversarios ("Dirty Dozen") que deben devolver PERMISSION_DENIED
1. Lectura no autenticada de `/channel/primary`.
2. Creación con correo de administrador sin `email_verified: true`.
3. Creación de un segundo canal `/channel/canal2` (violación de canal único `primary`).
4. Inyección de campo fantasma (`isSuperAdmin: true`) en `/channel/primary`.
5. Suplantación de `ownerUid` al crear un medio en `/channel/primary/contents/m1`.
6. Esquema peligroso `javascript:alert(1)` en `url` de contenido.
7. Enlace prohibido de YouTube (`https://www.youtube.com/watch?v=...`) o Facebook en `url`.
8. Documento huérfano en `/channel/inexistente/contents/m1`.
9. ID de documento malicioso > 128 caracteres o con caracteres especiales.
10. Falsificación de `createdAt` con fecha del cliente en `/channel/primary/schedule/b1`.
11. Mutación de campo inmutable `ownerUid` durante una actualización.
12. Consulta `list` sin filtrar por `ownerUid == request.auth.uid` por otro usuario.
