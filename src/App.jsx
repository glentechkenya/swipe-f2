import { useState, useEffect } from "react";
import Receiver from "./Receiver.jsx";
import Sender from "./Sender.jsx";

export default function App() {
  const [mode, setMode] = useState(null);

  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash) {
      setMode("sender");
    } else {
      setMode("receiver");
    }
  }, []);

  if (mode === null) return null;

  return (
    <div className="container">
      <h1>Swipe F2</h1>
      <p className="tagline">Your Screen. Anywhere. Instantly.</p>
      {mode === "receiver" ? <Receiver /> : <Sender />}
    </div>
  );
}
