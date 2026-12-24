import { useState, useEffect, useRef } from "react";
import { io } from "socket.io-client";
import QRCode from "qrcode";

const socket = io({
  path: "/api/socket-io/socket.io",
  transports: ["websocket"],
  autoConnect: false,
});

export default function Receiver() {
  const [session, setSession] = useState(null);
  const [qrUrl, setQrUrl] = useState("");
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [videoUrl, setVideoUrl] = useState(null);
  const [muted, setMuted] = useState(true);
  const videoRef = useRef(null);
  const pcRef = useRef(null);
  const streamRef = useRef(null);

  useEffect(() => {
    socket.connect();

    socket.on("sender:joined", () => {
      setStatus("sender-joined");
    });

    socket.on("signal", async ({ data }) => {
      if (!pcRef.current) return;
      if (data.type === "offer") {
        await pcRef.current.setRemoteDescription(new RTCSessionDescription(data));
        const answer = await pcRef.current.createAnswer();
        await pcRef.current.setLocalDescription(answer);
        socket.emit("signal", {
          sessionId: socket.data.sessionId,
          target: "sender",
          data: answer,
        });
      } else if (data.type === "ice") {
        try {
          await pcRef.current.addIceCandidate(new RTCIceCandidate(data.candidate));
        } catch (e) {}
      }
    });

    socket.on("declined", () => {
      setStatus("waiting");
      cleanup();
    });

    socket.on("stopped", () => {
      cleanup();
      setStatus("idle");
      setSession(null);
    });

    socket.on("sender:left", () => {
      cleanup();
      setStatus("waiting");
    });

    return () => {
      socket.disconnect();
      cleanup();
    };
  }, []);

  function cleanup() {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setVideoUrl(null);
  }

  async function createSession() {
    setError("");
    setStatus("creating");
    socket.emit("receiver:create", async (result) => {
      if (result.error) {
        setError("Could not create session. Try again.");
        setStatus("idle");
        return;
      }
      setSession(result);
      socket.data.sessionId = result.sessionId;
      setStatus("waiting");
      const url = `${window.location.origin}/#${result.token}`;
      const qr = await QRCode.toDataURL(url, { width: 200 });
      setQrUrl(qr);
    });
  }

  async function accept() {
    setStatus("accepting");
    socket.emit("receiver:accept", { sessionId: session.sessionId });

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    pcRef.current = pc;

    pc.ontrack = (event) => {
      const stream = event.streams[0];
      streamRef.current = stream;
      setVideoUrl(stream);
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit("signal", {
          sessionId: session.sessionId,
          target: "sender",
          data: { type: "ice", candidate: event.candidate },
        });
      }
    };

    setStatus("connected");
  }

  function decline() {
    socket.emit("receiver:decline", { sessionId: session.sessionId });
    cleanup();
    setStatus("waiting");
  }

  function stop() {
    socket.emit("stop", { sessionId: session.sessionId });
    cleanup();
    setStatus("idle");
    setSession(null);
  }

  function toggleFullscreen() {
    if (videoRef.current) {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else {
        videoRef.current.requestFullscreen();
      }
    }
  }

  function unmute() {
    if (videoRef.current) {
      videoRef.current.muted = false;
      setMuted(false);
    }
  }

  return (
    <div>
      {status === "idle" && (
        <button onClick={createSession}>Create Session</button>
      )}

      {status === "waiting" && session && (
        <>
          <div className="qr-container">
            <img src={qrUrl} alt="QR Code" />
          </div>
          <p>Or enter this code on the sender:</p>
          <div className="code-display">{session.code}</div>
          <p className="status">Waiting for sender...</p>
          <button className="secondary" onClick={createSession}>
            New Code
          </button>
        </>
      )}

      {status === "sender-joined" && (
        <>
          <p className="status">A sender wants to share their screen.</p>
          <button onClick={accept}>Accept</button>
          <button className="danger" onClick={decline}>
            Decline
          </button>
        </>
      )}

      {status === "accepting" && (
        <p className="status">Connecting...</p>
      )}

      {status === "connected" && videoUrl && (
        <>
          <div className="video-container">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted={muted}
              srcObject={videoUrl}
            />
          </div>
          <div className="video-controls">
            {muted && (
              <button onClick={unmute}>Tap for Sound</button>
            )}
            <button onClick={toggleFullscreen}>Full Screen</button>
            <button className="danger" onClick={stop}>
              Disconnect
            </button>
          </div>
        </>
      )}

      {error && <p className="error">{error}</p>}
    </div>
  );
}
