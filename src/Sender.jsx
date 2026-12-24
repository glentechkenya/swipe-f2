import { useState, useEffect, useRef } from "react";
import { io } from "socket.io-client";

const socket = io({
  path: "/api/socket-io/socket.io",
  transports: ["websocket"],
  autoConnect: false,
});

export default function Sender() {
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const pcRef = useRef(null);
  const streamRef = useRef(null);

  const isPhone = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  const canCapture =
    typeof navigator.mediaDevices?.getDisplayMedia === "function";

  useEffect(() => {
    socket.connect();

    socket.on("accepted", async () => {
      await startSharing();
    });

    socket.on("declined", () => {
      cleanup();
      setStatus("declined");
    });

    socket.on("stopped", () => {
      cleanup();
      setStatus("idle");
    });

    socket.on("signal", async ({ data }) => {
      if (!pcRef.current) return;
      if (data.type === "answer") {
        await pcRef.current.setRemoteDescription(
          new RTCSessionDescription(data)
        );
      } else if (data.type === "ice") {
        try {
          await pcRef.current.addIceCandidate(
            new RTCIceCandidate(data.candidate)
          );
        } catch (e) {}
      }
    });

    const hash = window.location.hash.slice(1);
    if (hash) {
      joinWithToken(hash);
    }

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
  }

  function joinWithToken(token) {
    setStatus("joining");
    socket.emit("sender:join", { token }, (result) => {
      if (result.error === "INVALID_CODE") {
        setError("Invalid or expired code.");
        setStatus("error");
      } else if (result.error === "SESSION_BUSY") {
        setError("This session already has a sender.");
        setStatus("error");
      } else if (result.error === "RATE_LIMITED") {
        setError("Too many attempts. Wait a minute.");
        setStatus("error");
      } else {
        socket.data.sessionId = result.sessionId;
        setStatus("joined");
      }
    });
  }

  function joinWithCode() {
    if (!/^\d{6}$/.test(code)) {
      setError("Enter a 6-digit code.");
      return;
    }
    setError("");
    setStatus("joining");
    socket.emit("sender:join", { code }, (result) => {
      if (result.error === "INVALID_CODE") {
        setError("Invalid or expired code.");
        setStatus("error");
      } else if (result.error === "SESSION_BUSY") {
        setError("This session already has a sender.");
        setStatus("error");
      } else if (result.error === "RATE_LIMITED") {
        setError("Too many attempts. Wait a minute.");
        setStatus("error");
      } else {
        socket.data.sessionId = result.sessionId;
        setStatus("joined");
      }
    });
  }

  async function startSharing() {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      streamRef.current = stream;

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      pcRef.current = pc;

      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          socket.emit("signal", {
            sessionId: socket.data.sessionId,
            target: "receiver",
            data: { type: "ice", candidate: event.candidate },
          });
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("signal", {
        sessionId: socket.data.sessionId,
        target: "receiver",
        data: offer,
      });

      setStatus("sharing");
    } catch (e) {
      setError("Screen sharing was denied or failed.");
      setStatus("error");
    }
  }

  function stop() {
    socket.emit("stop", { sessionId: socket.data.sessionId });
    cleanup();
    setStatus("idle");
  }

  if (isPhone) {
    return (
      <div className="phone-warning">
        Phone screen sharing is not supported yet.
      </div>
    );
  }

  if (!canCapture) {
    return (
      <div className="phone-warning">
        This browser cannot capture your screen. Use a desktop browser.
      </div>
    );
  }

  return (
    <div>
      {status === "idle" && (
        <>
          <p>Enter the 6-digit code from the receiver:</p>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            maxLength={6}
            inputMode="numeric"
            placeholder="000000"
          />
          <br />
          <button onClick={joinWithCode}>Join</button>
        </>
      )}

      {status === "joining" && <p className="status">Joining...</p>}

      {status === "joined" && (
        <p className="status">Waiting for receiver to accept...</p>
      )}

      {status === "sharing" && (
        <>
          <p className="status">Sharing your screen.</p>
          <button className="danger" onClick={stop}>
            Stop Sharing
          </button>
        </>
      )}

      {status === "declined" && (
        <>
          <p className="error">The receiver declined.</p>
          <button onClick={() => setStatus("idle")}>Try Again</button>
        </>
      )}

      {status === "error" && (
        <>
          <p className="error">{error}</p>
          <button onClick={() => setStatus("idle")}>Try Again</button>
        </>
      )}
    </div>
  );
}
