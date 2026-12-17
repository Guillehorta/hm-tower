
import React, { useRef, useEffect, useState, useCallback } from 'react';

interface CameraProps {
  onCapture: (base64: string) => void;
  isLoading?: boolean;
  facingMode?: 'user' | 'environment';
  overlayMode?: 'face' | 'photo';
}

export const Camera: React.FC<CameraProps> = ({
  onCapture,
  isLoading,
  facingMode = 'user',
  overlayMode = 'face'
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeFacingMode, setActiveFacingMode] = useState<'user' | 'environment'>(facingMode);

  useEffect(() => {
    setActiveFacingMode(facingMode);
  }, [facingMode]);

  const startCamera = useCallback(async () => {
    setError(null);
    if (streamRef.current) {
      try {
        streamRef.current.getTracks().forEach(track => track.stop());
      } catch (e) {
        console.warn("Error stopping previous track", e);
      }
      streamRef.current = null;
      setStream(null);
    }
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Dispositivo de câmera não disponível ou não suportado pelo navegador.");
      }
      let mediaStream: MediaStream;
      try {
        const videoConstraints: MediaTrackConstraints = overlayMode === 'photo'
          ? {
              facingMode: activeFacingMode,
              width: { ideal: 1280 },
              height: { ideal: 960 }
            }
          : {
              facingMode: activeFacingMode,
              width: { ideal: 480 },
              height: { ideal: 640 },
              aspectRatio: { ideal: 0.75 }
            };
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false
        });
      } catch (firstErr: any) {
        const firstErrName = firstErr?.name || '';
        const firstErrMsg = (firstErr?.message || '').toLowerCase();
        if (
          firstErrName === 'NotAllowedError' ||
          firstErrName === 'PermissionDeniedError' ||
          firstErrName === 'PermissionDismissedError' ||
          firstErrMsg.includes('permission dismissed') ||
          firstErrMsg.includes('permission denied') ||
          firstErrMsg.includes('dismissed') ||
          firstErrMsg.includes('denied')
        ) {
          throw firstErr;
        }
        console.warn("Could not load camera with ideal constraints, trying basic video constraints...", firstErr);
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false
        });
      }
      setStream(mediaStream);
      streamRef.current = mediaStream;
      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
      }
    } catch (err: any) {
      let msg = "Não foi possível acessar a câmera.";
      const errName = err?.name || '';
      const errMsg = (err?.message || '').toLowerCase();

      if (
        errName === 'NotAllowedError' || 
        errName === 'PermissionDeniedError' || 
        errName === 'PermissionDismissedError' ||
        errMsg.includes('permission dismissed') ||
        errMsg.includes('permission denied') ||
        errMsg.includes('dismissed') ||
        errMsg.includes('denied') ||
        errMsg.includes('not allowed')
      ) {
        msg = "Acesso à câmera foi recusado ou dispensado. Você pode tentar novamente concedendo permissão ou fazer o upload de uma foto de arquivo.";
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError' || errMsg.includes('requested device not found')) {
        msg = "Nenhuma câmera encontrada no dispositivo. Por favor, faça o upload de um arquivo de foto.";
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        msg = "A câmera está sendo usada por outro aplicativo.";
      } else if (err.message) {
        msg = err.message;
      }
      setError(msg);
      console.warn("Camera access status:", msg, err);
    }
  }, [activeFacingMode, overlayMode]);

  useEffect(() => {
    startCamera();
    return () => {
      if (streamRef.current) {
        try {
          streamRef.current.getTracks().forEach(track => track.stop());
        } catch (e) {
          console.warn("Error stopping tracks on unmount", e);
        }
      }
    };
  }, [startCamera]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          onCapture(reader.result);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const capture = () => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      if (!video.videoWidth || !video.videoHeight) return;
      const canvas = canvasRef.current;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        onCapture(dataUrl);
      }
    }
  };

  const containerAspect = overlayMode === 'photo' ? 'aspect-[4/3]' : 'aspect-[3/4]';
  const mirrorVideo = activeFacingMode === 'user' ? 'scale-x-[-1]' : '';

  return (
    <div className={`relative w-full max-w-sm mx-auto ${containerAspect} bg-black rounded-2xl overflow-hidden shadow-2xl border-4 border-white`}>
      {error ? (
        <div className="flex flex-col items-center justify-center h-full p-6 text-center text-white bg-slate-800">
          <i className="fas fa-exclamation-triangle text-4xl mb-4 text-amber-500"></i>
          <p className="text-sm mb-4">{error}</p>
          <div className="flex flex-col gap-2 w-full max-w-[200px]">
            <button 
              type="button"
              onClick={startCamera}
              className="px-4 py-2 bg-indigo-600 rounded-lg hover:bg-indigo-700 transition font-bold text-xs"
            >
              Tentar Novamente
            </button>
            <label className="px-4 py-2 bg-slate-700 text-white rounded-lg hover:bg-slate-600 transition cursor-pointer flex items-center justify-center gap-2 text-xs font-bold">
              <i className="fas fa-upload"></i>
              Enviar Arquivo
              <input 
                type="file" 
                accept="image/*" 
                onChange={handleFileUpload} 
                className="hidden" 
              />
            </label>
          </div>
        </div>
      ) : (
        <>
          <div className="absolute top-4 right-4 z-10 flex items-center gap-2">
            {overlayMode === 'photo' && (
              <button
                type="button"
                onClick={() => setActiveFacingMode(prev => prev === 'environment' ? 'user' : 'environment')}
                className="w-10 h-10 bg-black/60 hover:bg-black/80 text-white rounded-full flex items-center justify-center transition cursor-pointer shadow-lg backdrop-blur"
                title="Alternar Câmera"
              >
                <i className="fas fa-sync-alt text-sm"></i>
              </button>
            )}
            <label className="w-10 h-10 bg-black/60 hover:bg-black/80 text-white rounded-full flex items-center justify-center transition cursor-pointer shadow-lg backdrop-blur" title="Enviar Arquivo de Imagem">
              <i className="fas fa-upload text-sm"></i>
              <input 
                type="file" 
                accept="image/*" 
                onChange={handleFileUpload} 
                className="hidden" 
              />
            </label>
          </div>

          <video 
            ref={videoRef} 
            autoPlay 
            playsInline 
            className={`w-full h-full object-cover ${mirrorVideo}`} 
          />
          <canvas ref={canvasRef} className="hidden" />
          
          {overlayMode === 'face' && (
            <div className="absolute inset-0 pointer-events-none border-[40px] border-black/20">
              <div className="w-full h-full border-2 border-dashed border-white/50 rounded-full opacity-30"></div>
            </div>
          )}

          <div className="absolute bottom-6 left-1/2 -translate-x-1/2">
            <button
              type="button"
              onClick={capture}
              disabled={isLoading}
              className={`w-16 h-16 rounded-full border-4 border-white flex items-center justify-center transition-all ${
                isLoading ? 'bg-slate-400 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-700 active:scale-95'
              }`}
              title="Tirar Foto"
            >
              {isLoading ? (
                <div className="w-6 h-6 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
              ) : (
                <div className="w-10 h-10 bg-white rounded-full opacity-50"></div>
              )}
            </button>
          </div>

          {isLoading && (
            <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
              <div className="bg-white/90 backdrop-blur px-6 py-3 rounded-full shadow-lg flex items-center gap-3">
                <div className="w-5 h-5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin"></div>
                <span className="font-medium text-indigo-900">Validando biometria...</span>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
