import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Ocurrió un error inesperado en el panel administrativo.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary capturó un error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0A0D12] text-[#F1F5F9] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#111620] border border-[#242D3D] rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-3 text-[#F59E0B]">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h1 className="text-lg font-bold text-white">Error en la interfaz</h1>
            </div>
            <p className="text-sm text-[#94A3B8] leading-relaxed">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white font-semibold text-sm transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Recargar panel
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
