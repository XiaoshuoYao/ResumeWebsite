"use client";

import { useRef, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";

interface WebDemoPlayerProps {
  demoPath: string;
  poster?: string;
  title?: string;
}

/**
 * Click-to-mount interactive WebGL player: shows a static poster until the
 * visitor asks for it so page transitions stay fluid and scroll wheel input is
 * not captured prematurely.
 */
export default function WebDemoPlayer({ demoPath, poster, title = "Interactive Demo" }: WebDemoPlayerProps) {
  const { t, locale } = useLanguage();
  const [active, setActive] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const start = () => {
    setIsLoading(true);
    setActive(true);
  };

  const stop = () => {
    setActive(false);
    setIsLoading(false);
  };

  return (
    <div className="unity-player">
      <div className="unity-player__bar">
        <h3>
          {title} · {locale === "zh" ? "浏览器实时试玩沙盒" : "Live Browser Sandbox"}
        </h3>
        {active && (
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="button" onClick={() => iframeRef.current?.requestFullscreen?.()}>
              {t("project.fullscreen")}
            </button>
            <button type="button" onClick={stop}>
              {t("project.stopDemo")}
            </button>
          </div>
        )}
      </div>

      <div className="unity-player__frame" style={{ borderRadius: "8px" }}>
        {!active ? (
          <button
            type="button"
            onClick={start}
            style={{
              position: "relative",
              display: "flex",
              width: "100%",
              height: "100%",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              border: 0,
              padding: 0,
              background: poster ? `#1a1510 url(${poster}) center / cover no-repeat` : "#1a1510",
            }}
          >
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.65rem",
                padding: "0.75rem 1.35rem",
                borderRadius: "999px",
                background: "rgba(24, 19, 14, 0.82)",
                border: "1px solid rgba(243, 234, 217, 0.3)",
                color: "#f3ead9",
                fontSize: "0.95rem",
                fontWeight: 600,
                boxShadow: "0 8px 28px rgba(0, 0, 0, 0.38)",
                backdropFilter: "blur(8px)",
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  display: "inline-block",
                  width: 0,
                  height: 0,
                  borderStyle: "solid",
                  borderWidth: "0.42rem 0 0.42rem 0.72rem",
                  borderColor: "transparent transparent transparent #e6b468",
                }}
              />
              {t("project.launchDemo")}
            </span>
          </button>
        ) : (
          <>
            {isLoading && (
              <div className="unity-player__loading">
                <i />
                <p>{t("project.demoLoading")}</p>
              </div>
            )}
            <iframe
              ref={iframeRef}
              src={`${demoPath}/index.html`}
              title={title}
              allowFullScreen
              onLoad={() => setIsLoading(false)}
            />
          </>
        )}
      </div>
    </div>
  );
}
