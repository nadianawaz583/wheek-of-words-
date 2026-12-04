import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff, Volume2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { Avatar } from './DesignSystem';

export const CallOverlay: React.FC = () => {
  const { user, incomingCall, outgoingCallTarget, wsSend, subscribeWs, clearCall, showToast } = useApp();

  const [callState, setCallState] = useState<'idle' | 'ringing_out' | 'ringing_in' | 'active'>('idle');
  const [muted, setMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [speakerHigh, setSpeakerHigh] = useState(true);
  const [elapsedSec, setElapsedSec] = useState(0);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const activeCallIdRef = useRef<string | null>(null);
  const targetUserIdRef = useRef<string | null>(null);

  const cleanupPeer = () => {
    pcRef.current?.close();
    pcRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setCallState('idle');
    setElapsedSec(0);
    activeCallIdRef.current = null;
    targetUserIdRef.current = null;
    clearCall();
  };

  useEffect(() => {
    if (callState !== 'active') return;
    const iv = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(iv);
  }, [callState]);

  useEffect(() => {
    return () => {
      pcRef.current?.close();
      pcRef.current = null;
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    };
  }, []);

  const setupPeerConnection = async (callType: 'audio' | 'video', targetId: string, callId: string) => {
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('Voice and video calling is not supported in this browser.');
    }
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    pcRef.current = pc;

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Media devices unavailable');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: callType === 'video',
      });
      localStreamRef.current = stream;
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    } catch {
      showToast('Microphone/camera hardware unavailable; continuing signaling session.', 'info');
    }

    pc.ontrack = (ev) => {
      if (remoteVideoRef.current && ev.streams[0]) {
        remoteVideoRef.current.srcObject = ev.streams[0];
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        wsSend({
          type: 'call:ice',
          callId,
          targetUserId: targetId,
          candidate: ev.candidate,
        });
      }
    };

    return pc;
  };

  // Outgoing call initiation
  useEffect(() => {
    if (!outgoingCallTarget || !user) return;
    const callId = `call_${crypto.randomUUID()}`;
    activeCallIdRef.current = callId;
    targetUserIdRef.current = outgoingCallTarget.userId;
    setCallState('ringing_out');

    (async () => {
      try {
        const pc = await setupPeerConnection(outgoingCallTarget.callType, outgoingCallTarget.userId, callId);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        wsSend({
          type: 'call:offer',
          callId,
          targetUserId: outgoingCallTarget.userId,
          conversationId: outgoingCallTarget.conversationId,
          callType: outgoingCallTarget.callType,
          offer,
        });
      } catch (err: any) {
        showToast(err?.message || 'Could not start call', 'error');
        cleanupPeer();
      }
    })();
  }, [outgoingCallTarget, user]);

  // Incoming call arrival
  useEffect(() => {
    if (incomingCall && callState === 'idle') {
      activeCallIdRef.current = incomingCall.callId;
      targetUserIdRef.current = incomingCall.fromUserId;
      setCallState('ringing_in');
    }
  }, [incomingCall, callState]);

  // Signaling events
  useEffect(() => {
    return subscribeWs(async (msg) => {
      if (!activeCallIdRef.current || msg.callId !== activeCallIdRef.current) return;
      try {
        if (msg.type === 'call:answer' && pcRef.current) {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(msg.answer));
          setCallState('active');
        } else if (msg.type === 'call:ice' && pcRef.current && msg.candidate) {
          await pcRef.current.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
        } else if (msg.type === 'call:reject' || msg.type === 'call:hangup') {
          showToast(msg.type === 'call:reject' ? 'Call declined' : 'Call ended', 'info');
          cleanupPeer();
        }
      } catch {
        showToast('Call connection failed', 'error');
        cleanupPeer();
      }
    });
  }, [subscribeWs]);

  const handleAccept = async () => {
    if (!incomingCall) return;
    try {
      const pc = await setupPeerConnection(incomingCall.callType, incomingCall.fromUserId, incomingCall.callId);
      await pc.setRemoteDescription(new RTCSessionDescription(incomingCall.offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      wsSend({
        type: 'call:answer',
        callId: incomingCall.callId,
        targetUserId: incomingCall.fromUserId,
        answer,
      });
      setCallState('active');
    } catch (err: any) {
      showToast(err?.message || 'Could not answer call', 'error');
      cleanupPeer();
    }
  };

  const handleReject = () => {
    if (!incomingCall) return;
    wsSend({
      type: 'call:reject',
      callId: incomingCall.callId,
      targetUserId: incomingCall.fromUserId,
    });
    cleanupPeer();
  };

  const handleHangup = () => {
    if (activeCallIdRef.current && targetUserIdRef.current) {
      wsSend({
        type: 'call:hangup',
        callId: activeCallIdRef.current,
        targetUserId: targetUserIdRef.current,
        durationSeconds: elapsedSec,
      });
    }
    cleanupPeer();
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
  };

  const toggleCamera = () => {
    const next = !camOff;
    setCamOff(next);
    localStreamRef.current?.getVideoTracks().forEach((t) => (t.enabled = !next));
  };

  if (callState === 'idle') return null;

  const peerDisplay =
    outgoingCallTarget?.displayName || incomingCall?.caller?.display_name || incomingCall?.caller?.username || 'Caller';
  const peerAvatar = outgoingCallTarget?.avatarUrl || incomingCall?.caller?.avatar_url || '';
  const isVideo = (outgoingCallTarget?.callType || incomingCall?.callType) === 'video';

  return (
    <div className="fixed inset-0 z-50 bg-[#090B10]/95 backdrop-blur-xl flex flex-col items-center justify-between p-6 text-white">
      <div className="text-center mt-8 space-y-2">
        <Avatar src={peerAvatar} name={peerDisplay} size="xl" ring />
        <h3 className="text-xl font-display font-bold pt-2">{peerDisplay}</h3>
        <p className="text-xs font-mono text-[#B9A5FF]">
          {callState === 'ringing_out'
            ? 'Calling...'
            : callState === 'ringing_in'
              ? `Incoming ${isVideo ? 'Video' : 'Voice'} Call`
              : `${Math.floor(elapsedSec / 60)
                  .toString()
                  .padStart(2, '0')}:${(elapsedSec % 60).toString().padStart(2, '0')}`}
        </p>
      </div>

      {isVideo && (
        <div className="relative w-full max-w-2xl aspect-video rounded-3xl overflow-hidden bg-[#111318] border border-white/10 my-4">
          <video ref={remoteVideoRef} autoPlay playsInline className="w-full h-full object-cover" />
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            className="absolute bottom-3 right-3 w-32 aspect-video rounded-xl object-cover border border-white/20 bg-black"
          />
        </div>
      )}

      <div className="flex items-center gap-4 mb-6">
        {callState === 'ringing_in' ? (
          <>
            <button
              type="button"
              onClick={handleReject}
              className="w-14 h-14 rounded-full bg-red-600 hover:bg-red-700 flex items-center justify-center"
              aria-label="Reject call"
            >
              <PhoneOff className="w-6 h-6" />
            </button>
            <button
              type="button"
              onClick={() => void handleAccept()}
              className="w-14 h-14 rounded-full bg-emerald-500 hover:bg-emerald-600 flex items-center justify-center"
              aria-label="Accept call"
            >
              <Phone className="w-6 h-6" />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={toggleMute}
              className={`w-12 h-12 rounded-full flex items-center justify-center ${muted ? 'bg-white text-black' : 'bg-white/15'}`}
              aria-label="Mute"
            >
              {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>
            {isVideo && (
              <button
                type="button"
                onClick={toggleCamera}
                className={`w-12 h-12 rounded-full flex items-center justify-center ${camOff ? 'bg-white text-black' : 'bg-white/15'}`}
                aria-label="Camera"
              >
                {camOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => setSpeakerHigh((s) => !s)}
              className={`w-12 h-12 rounded-full flex items-center justify-center ${speakerHigh ? 'bg-[#8B5CF6]' : 'bg-white/15'}`}
              aria-label="Speaker"
            >
              <Volume2 className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={handleHangup}
              className="w-14 h-14 rounded-full bg-red-600 hover:bg-red-700 flex items-center justify-center"
              aria-label="Hang up"
            >
              <PhoneOff className="w-6 h-6" />
            </button>
          </>
        )}
      </div>
    </div>
  );
};
