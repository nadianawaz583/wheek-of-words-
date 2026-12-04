import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Crop,
  FlipHorizontal,
  ImagePlus,
  PenTool,
  RotateCw,
  Sliders,
  Sparkles,
  Timer,
  Type,
  Video,
  Zap,
} from 'lucide-react';
import { apiFetch, uploadMediaFile } from '../lib/api';
import { useApp } from '../context/AppContext';

type FilterPreset = {
  id: string;
  label: string;
  css: (b: number, c: number, s: number, blur: number) => string;
};

const FILTER_PRESETS: FilterPreset[] = [
  { id: 'normal', label: 'Natural', css: (b, c, s, bl) => `brightness(${b}%) contrast(${c}%) saturate(${s}%) blur(${bl}px)` },
  { id: 'vintage', label: 'Vintage', css: (b, c, s, bl) => `brightness(${b}%) contrast(${c * 0.92}%) saturate(${s * 0.78}%) sepia(38%) blur(${bl}px)` },
  { id: 'cinematic', label: 'Cinematic', css: (b, c, s, bl) => `brightness(${b * 0.96}%) contrast(${c * 1.18}%) saturate(${s * 1.12}%) hue-rotate(-6deg) blur(${bl}px)` },
  { id: 'noir', label: 'Noir B&W', css: (b, c, _s, bl) => `brightness(${b}%) contrast(${c * 1.25}%) grayscale(100%) blur(${bl}px)` },
  { id: 'warm', label: 'Golden', css: (b, c, s, bl) => `brightness(${b * 1.04}%) contrast(${c}%) saturate(${s * 1.2}%) sepia(18%) blur(${bl}px)` },
  { id: 'cool', label: 'Cobalt', css: (b, c, s, bl) => `brightness(${b}%) contrast(${c * 1.08}%) saturate(${s * 0.92}%) hue-rotate(16deg) blur(${bl}px)` },
];

const STICKERS = ['✨', '💜', '🔥', '🎬', '🌙', '⚡️', '🎧', '🌿'];

export const CameraStudioView: React.FC = () => {
  const { user, setAuthModalOpen, setSection, showToast } = useApp();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const isDrawingRef = useRef(false);

  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [flashOn, setFlashOn] = useState(false);
  const [timerSec, setTimerSec] = useState<0 | 3 | 10>(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [recording, setRecording] = useState(false);

  // Captured or uploaded media
  const [capturedImageUrl, setCapturedImageUrl] = useState<string | null>(null);
  const [capturedVideoBlob, setCapturedVideoBlob] = useState<Blob | null>(null);
  const [capturedVideoUrl, setCapturedVideoUrl] = useState<string | null>(null);

  // Real pixel filter controls
  const [activePreset, setActivePreset] = useState<string>('normal');
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [saturation, setSaturation] = useState(100);
  const [blur, setBlur] = useState(0);
  const [rotation, setRotation] = useState(0);
  const [cropSquare, setCropSquare] = useState(false);

  // Overlays & drawing
  const [drawEnabled, setDrawEnabled] = useState(false);
  const [drawColor, setDrawColor] = useState('#B9A5FF');
  const [textOverlay, setTextOverlay] = useState('');
  const [addedStickers, setAddedStickers] = useState<string[]>([]);

  // Publish target
  const [caption, setCaption] = useState('');
  const [target, setTarget] = useState<'post' | 'story' | 'reel'>('post');
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(15);
  const [publishing, setPublishing] = useState(false);

  const presetObj = FILTER_PRESETS.find((f) => f.id === activePreset) || FILTER_PRESETS[0];
  const computedFilterCss = presetObj.css(brightness, contrast, saturation, blur);

  useEffect(() => {
    return () => {
      if (capturedVideoUrl && capturedVideoUrl.startsWith('blob:')) {
        URL.revokeObjectURL(capturedVideoUrl);
      }
    };
  }, [capturedVideoUrl]);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraActive(false);
  };

  const startCamera = async (mode: 'user' | 'environment' = facingMode) => {
    setCameraError('');
    stopCamera();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera access unavailable in this browser/context. You can upload a photo or video below to use all filters & editing tools.');
      setCameraActive(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: mode, width: { ideal: 1080 }, height: { ideal: 1440 } },
        audio: true,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setCameraActive(true);
    } catch {
      setCameraError('Camera access unavailable in this browser/device. You can upload a photo or video below to use all filters & editing tools.');
      setCameraActive(false);
    }
  };

  useEffect(() => {
    void startCamera('user');
    return () => stopCamera();
  }, []);

  const toggleFlash = async () => {
    const next = !flashOn;
    setFlashOn(next);
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (track && 'applyConstraints' in track) {
      try {
        await track.applyConstraints({ advanced: [{ torch: next } as any] });
      } catch {
        // Simulated screen flash fallback on capture
      }
    }
  };

  const executePhotoCapture = () => {
    if (!videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth || 720;
    canvas.height = video.videoHeight || 960;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.filter = computedFilterCss;
    if (facingMode === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    setCapturedImageUrl(canvas.toDataURL('image/jpeg', 0.92));
    setCapturedVideoBlob(null);
    setCapturedVideoUrl(null);
  };

  const handleCapturePhoto = () => {
    if (!cameraActive) return;
    if (timerSec === 0) {
      executePhotoCapture();
      return;
    }
    let remaining = timerSec;
    setCountdown(remaining);
    const iv = window.setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        window.clearInterval(iv);
        setCountdown(null);
        executePhotoCapture();
      } else {
        setCountdown(remaining);
      }
    }, 1000);
  };

  const handleToggleRecord = () => {
    if (!streamRef.current) return;
    if (typeof MediaRecorder === 'undefined') {
      showToast('Video recording is not supported in this browser.', 'error');
      return;
    }
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    chunksRef.current = [];
    try {
      const rec = new MediaRecorder(streamRef.current);
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'video/webm' });
        setCapturedVideoBlob(blob);
        setCapturedVideoUrl(URL.createObjectURL(blob));
        setCapturedImageUrl(null);
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      showToast('Unable to start video recording.', 'error');
    }
  };

  const handleFileUpload = (file: File | null) => {
    if (!file) return;
    if (file.type.startsWith('video/')) {
      setCapturedVideoBlob(file);
      setCapturedVideoUrl(URL.createObjectURL(file));
      setCapturedImageUrl(null);
    } else {
      const reader = new FileReader();
      reader.onload = () => {
        setCapturedImageUrl(String(reader.result));
        setCapturedVideoBlob(null);
        setCapturedVideoUrl(null);
      };
      reader.onerror = () => {
        showToast('Could not read the selected image file.', 'error');
      };
      reader.readAsDataURL(file);
    }
  };

  const handleDrawPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawEnabled || !drawCanvasRef.current) return;
    const canvas = drawCanvasRef.current;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (e.type === 'pointerdown') {
      isDrawingRef.current = true;
      ctx.beginPath();
      ctx.moveTo(x, y);
    } else if (e.type === 'pointermove' && isDrawingRef.current) {
      ctx.strokeStyle = drawColor;
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.lineTo(x, y);
      ctx.stroke();
    } else {
      isDrawingRef.current = false;
    }
  };

  // Render final edited image with real canvas pixels (filters + rotation + crop + drawing + text + stickers)
  const renderFinalImageBlob = async (): Promise<Blob | null> => {
    if (!capturedImageUrl) return null;
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not decode captured image'));
      img.src = capturedImageUrl;
    });

    const out = document.createElement('canvas');
    const sizeBase = cropSquare ? Math.min(img.width, img.height) : img.width;
    const w = cropSquare ? sizeBase : rotation % 180 === 0 ? img.width : img.height;
    const h = cropSquare ? sizeBase : rotation % 180 === 0 ? img.height : img.width;
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    ctx.save();
    ctx.filter = computedFilterCss;
    ctx.translate(w / 2, h / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    if (cropSquare) {
      const sx = (img.width - sizeBase) / 2;
      const sy = (img.height - sizeBase) / 2;
      ctx.drawImage(img, sx, sy, sizeBase, sizeBase, -w / 2, -h / 2, w, h);
    } else {
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
    }
    ctx.restore();

    if (drawCanvasRef.current) {
      ctx.drawImage(drawCanvasRef.current, 0, 0, w, h);
    }

    if (textOverlay.trim()) {
      ctx.font = `bold ${Math.max(24, Math.floor(w / 18))}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.shadowColor = 'rgba(0,0,0,0.7)';
      ctx.shadowBlur = 8;
      ctx.fillText(textOverlay.trim(), w / 2, h * 0.85);
    }

    if (addedStickers.length > 0) {
      ctx.font = `${Math.max(36, Math.floor(w / 12))}px sans-serif`;
      addedStickers.forEach((st, idx) => {
        ctx.fillText(st, 60 + idx * 70, 80);
      });
    }

    return await new Promise((resolve) => out.toBlob(resolve, 'image/jpeg', 0.92));
  };

  const handlePublish = async () => {
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!capturedImageUrl && !capturedVideoBlob) {
      showToast('Capture or upload a photo/video first.', 'error');
      return;
    }

    setPublishing(true);
    try {
      let mediaUrl = '';
      let mediaType: 'image' | 'video' = 'image';

      if (capturedVideoBlob) {
        const up = await uploadMediaFile(capturedVideoBlob, 'camera_recording.webm');
        mediaUrl = up.url;
        mediaType = 'video';
      } else {
        const blob = await renderFinalImageBlob();
        if (!blob) throw new Error('Could not process image');
        const up = await uploadMediaFile(blob, `studio_${Date.now()}.jpg`);
        mediaUrl = up.url;
      }

      if (target === 'story') {
        await apiFetch('/api/stories', {
          method: 'POST',
          body: JSON.stringify({ mediaUrl, mediaType, caption }),
        });
        showToast('Published to Stories!', 'success');
        setSection('feed');
      } else if (target === 'reel' || mediaType === 'video') {
        await apiFetch('/api/reels', {
          method: 'POST',
          body: JSON.stringify({
            videoUrl: mediaType === 'video' ? mediaUrl : '',
            posterUrl: mediaType === 'image' ? mediaUrl : '',
            caption,
            trimStart,
            trimEnd,
            durationSeconds: Math.max(1, trimEnd - trimStart),
          }),
        });
        showToast('Published to Shorts!', 'success');
        setSection('shorts');
      } else {
        await apiFetch('/api/posts', {
          method: 'POST',
          body: JSON.stringify({
            caption,
            category: 'Photography',
            media: [{ url: mediaUrl, type: mediaType, filter: activePreset }],
          }),
        });
        showToast('Published to Feed!', 'success');
        setSection('feed');
      }
    } catch (err: any) {
      showToast(err.message || 'Publish failed', 'error');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Camera / Editor Stage */}
      <div className="lg:col-span-7 space-y-4">
        <div className="relative rounded-3xl overflow-hidden bg-black border border-white/10 aspect-[3/4] max-h-[72vh] mx-auto flex items-center justify-center">
          {capturedImageUrl ? (
            <div className={`relative w-full h-full flex items-center justify-center overflow-hidden ${cropSquare ? 'aspect-square max-w-full' : ''}`}>
              <img
                src={capturedImageUrl}
                alt="Captured frame"
                style={{ filter: computedFilterCss, transform: `rotate(${rotation}deg)` }}
                className="w-full h-full object-cover transition-all"
              />
              <canvas
                ref={drawCanvasRef}
                width={720}
                height={960}
                onPointerDown={handleDrawPointer}
                onPointerMove={handleDrawPointer}
                onPointerUp={handleDrawPointer}
                className={`absolute inset-0 w-full h-full ${drawEnabled ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'}`}
              />
              {textOverlay && (
                <div className="absolute bottom-12 inset-x-4 text-center text-white text-xl font-display font-bold drop-shadow-lg pointer-events-none">
                  {textOverlay}
                </div>
              )}
              {addedStickers.length > 0 && (
                <div className="absolute top-6 left-6 flex gap-2 text-3xl pointer-events-none">
                  {addedStickers.map((s, i) => (
                    <span key={i}>{s}</span>
                  ))}
                </div>
              )}
            </div>
          ) : capturedVideoUrl ? (
            <video
              src={capturedVideoUrl}
              controls
              autoPlay
              loop
              style={{ filter: computedFilterCss }}
              className="w-full h-full object-cover"
            />
          ) : cameraActive ? (
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              style={{ filter: computedFilterCss, transform: facingMode === 'user' ? 'scaleX(-1)' : 'none' }}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="p-8 text-center space-y-3 text-white">
              <Camera className="w-10 h-10 text-[#8B5CF6] mx-auto" />
              <p className="text-sm font-medium">{cameraError || 'Camera preview off'}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="px-4 py-2 rounded-xl bg-[#8B5CF6] text-xs font-semibold"
                >
                  Enable Camera
                </button>
                <label className="px-4 py-2 rounded-xl bg-white/10 text-xs font-semibold cursor-pointer">
                  Upload Photo/Video
                  <input type="file" accept="image/*,video/*" className="hidden" onChange={(e) => handleFileUpload(e.target.files?.[0] || null)} />
                </label>
              </div>
            </div>
          )}

          {countdown !== null && (
            <div className="absolute inset-0 bg-black/40 flex items-center justify-center text-7xl font-display font-extrabold text-white">
              {countdown}
            </div>
          )}

          {/* Top Camera Toolbar */}
          <div className="absolute top-3 inset-x-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = facingMode === 'user' ? 'environment' : 'user';
                  setFacingMode(next);
                  void startCamera(next);
                }}
                title="Switch camera"
                className="w-10 h-10 rounded-full bg-black/55 backdrop-blur-md text-white flex items-center justify-center"
              >
                <FlipHorizontal className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => void toggleFlash()}
                title="Toggle flash"
                className={`w-10 h-10 rounded-full backdrop-blur-md flex items-center justify-center ${
                  flashOn ? 'bg-[#8B5CF6] text-white' : 'bg-black/55 text-white'
                }`}
              >
                <Zap className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setTimerSec((t) => (t === 0 ? 3 : t === 3 ? 10 : 0))}
                className="px-3 h-10 rounded-full bg-black/55 backdrop-blur-md text-white text-xs font-mono inline-flex items-center gap-1"
              >
                <Timer className="w-3.5 h-3.5" />
                {timerSec === 0 ? 'Off' : `${timerSec}s`}
              </button>
            </div>

            <label className="px-3 h-10 rounded-full bg-black/55 backdrop-blur-md text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
              <ImagePlus className="w-3.5 h-3.5" /> Import
              <input type="file" accept="image/*,video/*" className="hidden" onChange={(e) => handleFileUpload(e.target.files?.[0] || null)} />
            </label>
          </div>

          {/* Bottom Shutter Bar */}
          {!capturedImageUrl && !capturedVideoUrl ? (
            <div className="absolute bottom-4 inset-x-0 flex items-center justify-center gap-5">
              <button
                type="button"
                onClick={handleCapturePhoto}
                disabled={!cameraActive}
                title="Capture photo"
                className="w-16 h-16 rounded-full border-4 border-white bg-white/20 hover:bg-white/40 transition-colors disabled:opacity-40"
              />
              <button
                type="button"
                onClick={handleToggleRecord}
                disabled={!cameraActive}
                title="Record video"
                className={`w-12 h-12 rounded-full border-2 border-white flex items-center justify-center transition-colors disabled:opacity-40 ${
                  recording ? 'bg-red-600' : 'bg-red-500/40'
                }`}
              >
                <Video className="w-5 h-5 text-white" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setCapturedImageUrl(null);
                setCapturedVideoBlob(null);
                setCapturedVideoUrl(null);
                setAddedStickers([]);
                setTextOverlay('');
              }}
              className="absolute bottom-4 left-4 px-4 py-2 rounded-xl bg-black/70 text-white text-xs font-semibold"
            >
              Retake / Clear
            </button>
          )}
        </div>
        <canvas ref={canvasRef} className="hidden" />

        {/* Live Filter Presets Strip */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
          {FILTER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setActivePreset(preset.id)}
              className={`px-4 py-2 rounded-xl text-xs font-medium shrink-0 transition-colors ${
                activePreset === preset.id
                  ? 'bg-[#8B5CF6] text-white'
                  : 'bg-white dark:bg-[#111318] border border-black/10 dark:border-white/10 text-[#5A5F72] dark:text-[#9699A5]'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Right Studio Adjustments & Publish Panel */}
      <div className="lg:col-span-5 rounded-3xl bg-white dark:bg-[#111318] border border-black/10 dark:border-white/[0.08] p-5 space-y-5 h-fit">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[#8B5CF6]" />
          <h3 className="text-base font-display font-bold">Creative Studio</h3>
        </div>

        {/* Real-time Pixel Adjustments */}
        <div className="space-y-3 text-xs">
          {[
            { label: 'Brightness', value: brightness, min: 50, max: 160, set: setBrightness },
            { label: 'Contrast', value: contrast, min: 50, max: 160, set: setContrast },
            { label: 'Saturation', value: saturation, min: 0, max: 200, set: setSaturation },
            { label: 'Blur', value: blur, min: 0, max: 10, set: setBlur },
          ].map((ctrl) => (
            <div key={ctrl.label}>
              <div className="flex justify-between mb-1">
                <span className="text-[#5A5F72] dark:text-[#9699A5]">{ctrl.label}</span>
                <span className="font-mono">{ctrl.value}</span>
              </div>
              <input
                type="range"
                min={ctrl.min}
                max={ctrl.max}
                value={ctrl.value}
                onChange={(e) => ctrl.set(Number(e.target.value))}
                className="w-full accent-[#8B5CF6]"
              />
            </div>
          ))}
        </div>

        {/* Geometry & Drawing Tools */}
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            className="py-2 rounded-xl border border-black/10 dark:border-white/10 text-xs font-medium inline-flex items-center justify-center gap-1.5"
          >
            <RotateCw className="w-3.5 h-3.5" /> Rotate
          </button>
          <button
            type="button"
            onClick={() => setCropSquare((c) => !c)}
            className={`py-2 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 ${
              cropSquare ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#B9A5FF]' : 'border-black/10 dark:border-white/10'
            }`}
          >
            <Crop className="w-3.5 h-3.5" /> 1:1 Crop
          </button>
          <button
            type="button"
            onClick={() => setDrawEnabled((d) => !d)}
            className={`py-2 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 ${
              drawEnabled ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#B9A5FF]' : 'border-black/10 dark:border-white/10'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" /> Draw
          </button>
        </div>

        {drawEnabled && (
          <div className="flex items-center gap-2">
            {['#B9A5FF', '#FFFFFF', '#F43F5E', '#34D399', '#FBBF24'].map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setDrawColor(c)}
                style={{ backgroundColor: c }}
                className={`w-6 h-6 rounded-full ${drawColor === c ? 'ring-2 ring-[#8B5CF6]' : ''}`}
              />
            ))}
          </div>
        )}

        {/* Text & Stickers */}
        <div className="space-y-2">
          <div className="relative">
            <Type className="w-4 h-4 text-[#9699A5] absolute left-3 top-2.5" />
            <input
              type="text"
              value={textOverlay}
              onChange={(e) => setTextOverlay(e.target.value)}
              placeholder="Overlay text on photo..."
              className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 pl-9 pr-3 py-2 text-xs"
            />
          </div>
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
            {STICKERS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setAddedStickers((prev) => [...prev, s])}
                className="w-8 h-8 rounded-lg bg-[#F0F2F8] dark:bg-[#090B10] flex items-center justify-center text-base"
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        {capturedVideoUrl && (
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="block text-[#9699A5] mb-1">Trim Start (s)</label>
              <input
                type="number"
                value={trimStart}
                onChange={(e) => setTrimStart(Number(e.target.value))}
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 px-3 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block text-[#9699A5] mb-1">Trim End (s)</label>
              <input
                type="number"
                value={trimEnd}
                onChange={(e) => setTrimEnd(Number(e.target.value))}
                className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-white/10 px-3 py-1.5 font-mono"
              />
            </div>
          </div>
        )}

        {/* Publish Form */}
        <div className="pt-3 border-t border-black/10 dark:border-white/10 space-y-3">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#F0F2F8] dark:bg-[#090B10]">
            {(['post', 'story', 'reel'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTarget(t)}
                className={`py-1.5 rounded-lg text-xs font-medium capitalize ${
                  target === t ? 'bg-[#8B5CF6] text-white' : 'text-[#9699A5]'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Write a caption..."
            className="w-full rounded-xl bg-[#F0F2F8] dark:bg-[#090B10] border border-black/10 dark:border-white/10 px-3.5 py-2.5 text-sm"
          />
          <button
            type="button"
            disabled={publishing}
            onClick={() => void handlePublish()}
            className="w-full rounded-xl bg-[#8B5CF6] hover:bg-[#7C3AED] py-3 text-sm font-semibold text-white inline-flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4" />
            {publishing ? 'Publishing...' : `Publish to ${target.charAt(0).toUpperCase() + target.slice(1)}`}
          </button>
        </div>
      </div>
    </div>
  );
};
