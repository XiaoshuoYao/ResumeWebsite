"use client";

import { useRef, useState } from "react";

interface UnityPlayerProps {
  buildPath: string;
  title?: string;
}

export default function UnityPlayer({ buildPath, title = "Unity Game" }: UnityPlayerProps) {
  const [isLoading, setIsLoading] = useState(true);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  return (
    <div className="unity-player">
      <div className="unity-player__bar">
        <h3>{title}</h3>
        <button onClick={() => iframeRef.current?.requestFullscreen?.()}>Fullscreen</button>
      </div>
      <div className="unity-player__frame">
        {isLoading && (
          <div className="unity-player__loading">
            <i />
            <p>Loading Unity Player...</p>
          </div>
        )}
        <iframe
          ref={iframeRef}
          src={`${buildPath}/index.html`}
          title={title}
          allowFullScreen
          onLoad={() => setIsLoading(false)}
        />
      </div>
    </div>
  );
}
