import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Camera,
  RotateCw,
  Trash2,
  Upload,
  CheckCircle2,
  AlertCircle,
  SwitchCamera,
  Eye,
  X,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../lib/utils';

interface ClientPhotoCaptureProps {
  value?: string;
  capturedAt?: string;
  onChange: (dataUrl: string, capturedAt?: string) => void;
  variant?: 'dark' | 'light';
  required?: boolean;
  title?: string;
  helperText?: string;
  isFromRegistration?: boolean;
}

const MAX_DIMENSION = 900;
const JPEG_QUALITY = 0.78;

function compressImageFromSource(img: HTMLImageElement): string {
  let width = img.naturalWidth || img.width || 720;
  let height = img.naturalHeight || img.height || 720;

  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    if (width > height) {
      height = Math.round((height * MAX_DIMENSION) / width);
      width = MAX_DIMENSION;
    } else {
      width = Math.round((width * MAX_DIMENSION) / height);
      height = MAX_DIMENSION;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
}

export default function ClientPhotoCapture({
  value,
  capturedAt,
  onChange,
  variant = 'dark',
  required = false,
  title = 'Foto de Identificação do Cliente',
  helperText = 'Tire uma foto nítida do rosto do cliente (ou segurando o documento). A imagem ficará vinculada ao cadastro e ao termo para confirmação de identidade e eventual encaminhamento às autoridades competentes, se necessário.',
  isFromRegistration = false,
}: ClientPhotoCaptureProps) {
  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'active' | 'error'>('idle');
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraErrorMsg, setCameraErrorMsg] = useState<string | null>(null);
  const [showZoomModal, setShowZoomModal] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore track stop error
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, [stopCameraStream]);

  const startCamera = async (mode: 'user' | 'environment' = facingMode) => {
    stopCameraStream();
    setCameraErrorMsg(null);
    setCameraState('starting');

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraState('error');
      setCameraErrorMsg(
        'Câmera ao vivo indisponível neste navegador/ambiente. Use o botão "Câmera do Dispositivo / Arquivo" abaixo.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: mode,
          width: { ideal: 1080 },
          height: { ideal: 1080 },
        },
        audio: false,
      });

      streamRef.current = stream;
      setCameraState('active');

      // Attach stream after video element renders
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      });
    } catch (err: any) {
      stopCameraStream();
      setCameraState('error');
      const errName = err?.name || '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setCameraErrorMsg(
          'Permissão de câmera bloqueada. Autorize a câmera ou use o botão "Câmera do Dispositivo / Arquivo" abaixo.'
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setCameraErrorMsg(
          'Nenhuma câmera detectada ao vivo. Você pode enviar ou capturar uma foto pelo botão abaixo.'
        );
      } else {
        setCameraErrorMsg(
          'Não foi possível abrir a câmera ao vivo neste dispositivo. Use o botão "Câmera do Dispositivo / Arquivo" abaixo.'
        );
      }
    }
  };

  useEffect(() => {
    if (cameraState === 'active' && videoRef.current && streamRef.current) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        videoRef.current.play().catch(() => {});
      }
    }
  }, [cameraState]);

  const handleToggleCamera = () => {
    const nextMode: 'user' | 'environment' = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextMode);
    if (cameraState === 'active' || cameraState === 'starting') {
      startCamera(nextMode);
    }
  };

  const handleCaptureSnapshot = () => {
    const video = videoRef.current;
    if (!video) return;

    const vw = video.videoWidth || 720;
    const vh = video.videoHeight || 720;
    if (vw === 0 || vh === 0) {
      toast.error('Aguarde a imagem da câmera carregar antes de capturar.');
      return;
    }

    let targetW = vw;
    let targetH = vh;
    if (targetW > MAX_DIMENSION || targetH > MAX_DIMENSION) {
      if (targetW > targetH) {
        targetH = Math.round((targetH * MAX_DIMENSION) / targetW);
        targetW = MAX_DIMENSION;
      } else {
        targetW = Math.round((targetW * MAX_DIMENSION) / targetH);
        targetH = MAX_DIMENSION;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      toast.error('Erro ao processar captura da câmera.');
      return;
    }

    // Draw raw non-mirrored frame so facial features/documents remain accurate for authorities
    ctx.drawImage(video, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    const nowIso = new Date().toISOString();

    stopCameraStream();
    setCameraState('idle');
    onChange(dataUrl, nowIso);
    toast.success('Foto do cliente capturada e vinculada!');
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      toast.error('Selecione uma imagem válida (JPG, PNG ou WEBP).');
      return;
    }

    if (file.size > 20 * 1024 * 1024) {
      toast.error('Imagem muito grande. Escolha uma foto de até 20MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      const src = ev.target?.result as string;
      const img = new Image();
      img.onload = () => {
        const compressed = compressImageFromSource(img) || src;
        const nowIso = new Date().toISOString();
        stopCameraStream();
        setCameraState('idle');
        onChange(compressed, nowIso);
        toast.success('Foto do cliente anexada com sucesso!');
      };
      img.onerror = () => {
        onChange(src, new Date().toISOString());
        toast.success('Foto do cliente anexada com sucesso!');
      };
      img.src = src;
    };
    reader.readAsDataURL(file);

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleRemove = () => {
    stopCameraStream();
    setCameraState('idle');
    onChange('', undefined);
    toast.success('Foto removida.');
  };

  const isDark = variant === 'dark';

  return (
    <div
      className={cn(
        'rounded-2xl border p-4 sm:p-5 space-y-4 transition-colors',
        isDark
          ? 'bg-neutral-950/70 border-neutral-800 text-white'
          : 'bg-slate-50/70 border-slate-200 text-slate-900'
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1 flex-1 min-w-[200px]">
          <div className="flex flex-wrap items-center gap-2">
            <Camera className={cn('h-4 w-4 shrink-0', isDark ? 'text-[#D4AF37]' : 'text-blue-700')} />
            <span
              className={cn(
                'text-xs font-bold uppercase tracking-wider',
                isDark ? 'text-[#D4AF37]' : 'text-blue-900'
              )}
            >
              {title} {required && '*'}
            </span>
            {value ? (
              <span
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider border',
                  isDark
                    ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                    : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                )}
              >
                <CheckCircle2 className="h-3 w-3" />
                {isFromRegistration ? 'Foto do Cadastro Vinculada' : 'Foto Capturada'}
              </span>
            ) : required ? (
              <span
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider border',
                  isDark
                    ? 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                    : 'bg-amber-100 text-amber-800 border-amber-300'
                )}
              >
                Obrigatória
              </span>
            ) : null}
          </div>
          <p className={cn('text-[11px] leading-relaxed', isDark ? 'text-white/60' : 'text-slate-600')}>
            {helperText}
          </p>
        </div>
      </div>

      {/* Live Camera View */}
      {cameraState === 'active' || cameraState === 'starting' ? (
        <div className="space-y-3">
          <div className="relative rounded-2xl overflow-hidden bg-black border border-[#D4AF37]/40 aspect-[4/3] max-h-[340px] w-full flex items-center justify-center">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={cn(
                'w-full h-full object-cover',
                facingMode === 'user' && 'scale-x-[-1]'
              )}
            />
            {cameraState === 'starting' && (
              <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-2 text-white">
                <RotateCw className="h-6 w-6 animate-spin text-[#D4AF37]" />
                <span className="text-xs font-medium">Iniciando câmera...</span>
              </div>
            )}
            <div className="absolute bottom-2 left-2 right-2 flex justify-center pointer-events-none">
              <span className="px-2.5 py-1 rounded-md bg-black/70 text-white text-[10px] font-medium">
                Enquadre o rosto com boa iluminação
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCaptureSnapshot}
              disabled={cameraState !== 'active'}
              className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-md transition cursor-pointer"
            >
              <Camera className="h-4 w-4" />
              Capturar Foto Agora
            </button>

            <button
              type="button"
              onClick={handleToggleCamera}
              className={cn(
                'min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-semibold border flex items-center justify-center gap-1.5 transition cursor-pointer',
                isDark
                  ? 'bg-neutral-900 hover:bg-neutral-800 border-neutral-700 text-white'
                  : 'bg-white hover:bg-slate-100 border-slate-300 text-slate-800'
              )}
              title="Alternar entre câmera frontal e traseira"
            >
              <SwitchCamera className="h-4 w-4" />
              Virar Câmera
            </button>

            <button
              type="button"
              onClick={() => {
                stopCameraStream();
                setCameraState('idle');
              }}
              className={cn(
                'min-h-[44px] px-3.5 py-2.5 rounded-xl text-xs font-semibold border flex items-center justify-center gap-1.5 transition cursor-pointer',
                isDark
                  ? 'bg-neutral-900 hover:bg-neutral-800 border-neutral-800 text-white/80'
                  : 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
              )}
            >
              <X className="h-4 w-4" />
              Cancelar
            </button>
          </div>
        </div>
      ) : value ? (
        /* Captured / Linked Photo Preview */
        <div
          className={cn(
            'rounded-xl border p-3 sm:p-4 flex flex-col sm:flex-row items-center gap-4',
            isDark ? 'bg-neutral-900/60 border-neutral-800' : 'bg-white border-slate-200'
          )}
        >
          <div className="relative h-32 w-28 sm:h-32 sm:w-28 rounded-xl overflow-hidden border border-[#D4AF37]/40 bg-black shrink-0 shadow-md">
            <img
              src={value}
              alt="Foto do cliente"
              className="w-full h-full object-cover"
            />
          </div>

          <div className="flex-1 min-w-0 space-y-2.5 text-center sm:text-left w-full">
            <div className="space-y-0.5">
              <div className="flex items-center justify-center sm:justify-start gap-1.5">
                <ShieldCheck className={cn('h-4 w-4 shrink-0', isDark ? 'text-emerald-400' : 'text-emerald-600')} />
                <span className="text-xs font-bold">Identificação Facial Vinculada</span>
              </div>
              <p className={cn('text-[11px]', isDark ? 'text-white/55' : 'text-slate-500')}>
                {capturedAt
                  ? `Registrada em ${new Date(capturedAt).toLocaleString('pt-BR')}`
                  : 'Vinculada à ficha cadastral e contrato'}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
              <button
                type="button"
                onClick={() => setShowZoomModal(true)}
                className={cn(
                  'min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer',
                  isDark
                    ? 'bg-neutral-950 hover:bg-neutral-800 border-neutral-700 text-white'
                    : 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
                )}
              >
                <Eye className="h-3.5 w-3.5" /> Ampliar
              </button>

              <button
                type="button"
                onClick={() => startCamera()}
                className={cn(
                  'min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer',
                  isDark
                    ? 'bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 text-[#D4AF37] border border-[#D4AF37]/30'
                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                )}
              >
                <Camera className="h-3.5 w-3.5" /> Tirar Nova Foto
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={cn(
                  'min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer',
                  isDark
                    ? 'bg-neutral-950 hover:bg-neutral-800 border-neutral-700 text-white/85'
                    : 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
                )}
              >
                <Upload className="h-3.5 w-3.5" /> Trocar Arquivo
              </button>

              <button
                type="button"
                onClick={handleRemove}
                className={cn(
                  'min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition cursor-pointer',
                  isDark
                    ? 'bg-red-500/10 hover:bg-red-500/20 border-red-500/25 text-red-400'
                    : 'bg-red-50 hover:bg-red-100 border-red-200 text-red-700'
                )}
              >
                <Trash2 className="h-3.5 w-3.5" /> Excluir
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Empty Capture Controls */
        <div
          className={cn(
            'rounded-xl border border-dashed p-5 text-center space-y-3',
            isDark ? 'bg-neutral-900/40 border-neutral-700' : 'bg-white border-slate-300'
          )}
        >
          {cameraErrorMsg && (
            <div
              className={cn(
                'p-3 rounded-xl border text-left text-xs flex items-start gap-2',
                isDark
                  ? 'bg-amber-500/10 border-amber-500/25 text-amber-300'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              )}
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{cameraErrorMsg}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => startCamera()}
              className={cn(
                'min-h-[44px] px-5 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer shadow-sm',
                isDark
                  ? 'bg-[#D4AF37] hover:bg-[#B38F1D] text-black'
                  : 'bg-blue-600 hover:bg-blue-700 text-white'
              )}
            >
              <Camera className="h-4 w-4" />
              Abrir Câmera e Tirar Foto
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                'min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold border flex items-center justify-center gap-2 transition cursor-pointer',
                isDark
                  ? 'bg-neutral-900 hover:bg-neutral-800 border-neutral-700 text-white'
                  : 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-800'
              )}
            >
              <Upload className="h-4 w-4" />
              Câmera do Dispositivo / Arquivo
            </button>
          </div>
        </div>
      )}

      {/* Hidden Fallback Camera/File Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="user"
        onChange={handleFileSelected}
        className="hidden"
      />

      {/* Safe Legal Notice */}
      <div
        className={cn(
          'flex items-start gap-2 text-[10px] leading-relaxed pt-1',
          isDark ? 'text-white/45' : 'text-slate-500'
        )}
      >
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5 text-emerald-500" />
        <span>
          Registro fotográfico vinculado ao CPF/cadastro e assinatura eletrônica para validação de identidade e eventual acionamento de autoridades competentes em casos previstos em lei.
        </span>
      </div>

      {/* Preview Modal */}
      {showZoomModal && value && (
        <div
          onClick={() => setShowZoomModal(false)}
          className="fixed inset-0 z-[200] bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-[#0C0C0E] border border-neutral-800 rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl text-white"
          >
            <div className="flex items-center justify-between p-4 border-b border-neutral-800">
              <span className="text-xs font-bold uppercase tracking-wider text-[#D4AF37]">
                Foto Vinculada ao Cadastro
              </span>
              <button
                type="button"
                onClick={() => setShowZoomModal(false)}
                className="p-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white/80 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 bg-black flex items-center justify-center">
              <img
                src={value}
                alt="Foto ampliada do cliente"
                className="max-h-[70vh] w-auto object-contain rounded-xl"
              />
            </div>
            {capturedAt && (
              <div className="px-4 py-3 border-t border-neutral-800 text-[11px] text-white/60 text-center">
                Capturada em {new Date(capturedAt).toLocaleString('pt-BR')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
