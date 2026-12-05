import React from "react";
import {
  AbsoluteFill,
  Interactive,
  interpolate,
  useCurrentFrame,
} from "remotion";
import {
  EASE_OUT,
  FONT_DISPLAY,
  FONT_MONO,
  FONT_TEXT,
  ProviderMark,
  type ProviderId,
} from "../ui/brand";

type StreamItem = {
  id: string;
  provider: ProviderId;
  task: string;
  model: string;
  basePct: number;
  speed: number;
};

const STREAMS: StreamItem[] = [
  { id: "01", provider: "anthropic", task: "Bound sync queue retries", model: "Opus 5.5", basePct: 74, speed: 0.24 },
  { id: "02", provider: "openai", task: "Refactor SQLite session index", model: "GPT-6.2 Sol", basePct: 62, speed: 0.31 },
  { id: "03", provider: "gemini", task: "Audit provider argument escaping", model: "Gemini 4 Neon", basePct: 81, speed: 0.19 },
  { id: "04", provider: "anthropic", task: "Add iPhone 17 Pro bezel geometry", model: "Fable 5.2", basePct: 55, speed: 0.28 },
  { id: "05", provider: "openai", task: "Write SSH runner e2e suite", model: "GPT-6.2 Astra", basePct: 68, speed: 0.22 },
  { id: "06", provider: "gemini", task: "Review macOS memory pressure hook", model: "Gemini 4 Neon", basePct: 48, speed: 0.35 },
  { id: "07", provider: "ollama", task: "Local embeddings offline check", model: "Qwen 3 Coder", basePct: 72, speed: 0.26 },
  { id: "08", provider: "xai", task: "Benchmark 10-chat stream replay", model: "Grok Build", basePct: 59, speed: 0.29 },
  { id: "09", provider: "deepseek", task: "Verify token output budgets", model: "DeepSeek R2", basePct: 66, speed: 0.25 },
  { id: "10", provider: "anthropic", task: "Polish 12 theme engine seeds", model: "Opus 5.5", basePct: 84, speed: 0.17 },
];

/**
 * Scene 3 — Ten Concurrent Agents & Native Mac Speed (225 frames / 7.5s)
 * Beat 1 (0..118): Giant numeral rolls 4 -> 10 with 10 crisp live streaming rails.
 * Beat 2 (116..225): Pulls cleanly into verified Apple Silicon benchmarks
 *                    (26 ms first reply / -26.9% App CPU).
 */
export const TenAgentsScene: React.FC = () => {
  const frame = useCurrentFrame();

  const agentCount = Math.round(
    interpolate(frame, [16, 44], [4, 10], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_OUT,
    }),
  );

  const beat1Opacity = interpolate(frame, [0, 18, 108, 126], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const beat2Opacity = interpolate(frame, [118, 138], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  const latencyVal = Math.round(
    interpolate(frame, [126, 160], [116, 26], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_OUT,
    }),
  );

  const cpuDropVal = interpolate(frame, [130, 166], [0, 26.9], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EASE_OUT,
  });

  return (
    <AbsoluteFill
      name="Ten Agents Stage"
      style={{
        backgroundColor: "#060607",
        justifyContent: "center",
        alignItems: "center",
        overflow: "hidden",
      }}
    >
      {/* Ambient emerald / cobalt studio glow */}
      <Interactive.Div
        name="Speed Ambient Glow"
        style={{
          position: "absolute",
          width: 1180,
          height: 520,
          borderRadius: "50%",
          background:
            frame < 118
              ? "radial-gradient(ellipse at 50% 45%, rgba(143, 168, 255, 0.22) 0%, rgba(94, 216, 164, 0.12) 48%, transparent 78%)"
              : "radial-gradient(ellipse at 50% 50%, rgba(94, 216, 164, 0.22) 0%, rgba(66, 92, 235, 0.12) 52%, transparent 80%)",
          filter: "blur(74px)",
          opacity: interpolate(frame, [0, 26], [0, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
          }),
        }}
      />

      {/* Beat 1: 4 -> 10 concurrent agents + 10 synchronized stream rows */}
      <Interactive.Div
        name="Ten Agents Grid"
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 44,
          padding: "0 130px",
          opacity: beat1Opacity,
          scale: interpolate(frame, [0, 30, 108, 128], [0.95, 1, 1, 1.05], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
            output: "perceptual-scale",
          }),
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            gap: 28,
          }}
        >
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 138,
              fontWeight: 500,
              letterSpacing: "-0.055em",
              color: "#FFFFFF",
              lineHeight: 0.92,
              fontVariantNumeric: "tabular-nums",
              minWidth: 165,
              textAlign: "right",
            }}
          >
            {agentCount}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div
              style={{
                fontFamily: FONT_DISPLAY,
                fontSize: 64,
                fontWeight: 500,
                letterSpacing: "-0.038em",
                color: "#FFFFFF",
                lineHeight: 1.04,
              }}
            >
              concurrent agents.
            </div>
            <div
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 26,
                color: "#8E8E93",
                letterSpacing: "-0.01em",
              }}
            >
              Streaming live in parallel on Apple Silicon — zero UI lag.
            </div>
          </div>
        </div>

        {/* Two crisp columns of 5 live stream pills */}
        <div
          style={{
            width: 1440,
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: "14px 20px",
          }}
        >
          {STREAMS.map((s, idx) => {
            const delay = 18 + idx * 3;
            const rowOpacity = interpolate(frame, [delay, delay + 14], [0, 1], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_OUT,
            });
            const rowY = interpolate(frame, [delay, delay + 16], [18, 0], {
              extrapolateLeft: "clamp",
              extrapolateRight: "clamp",
              easing: EASE_OUT,
            });
            const fillPct = Math.min(98, s.basePct + frame * s.speed);
            const pulse = 0.55 + 0.45 * Math.sin(frame * 0.22 + idx * 0.9);

            return (
              <div
                key={s.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "16px 22px",
                  borderRadius: 16,
                  backgroundColor: "#121214",
                  border: "1px solid rgba(255, 255, 255, 0.10)",
                  opacity: rowOpacity,
                  translate: `0px ${rowY.toFixed(1)}px`,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <div
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      backgroundColor: "#5ED8A4",
                      boxShadow: `0 0 10px rgba(94, 216, 164, ${pulse.toFixed(2)})`,
                      opacity: pulse,
                    }}
                  />
                  <ProviderMark provider={s.provider} size={22} />
                  <span
                    style={{
                      fontFamily: FONT_TEXT,
                      fontSize: 21,
                      fontWeight: 500,
                      color: "#F6F6F7",
                      letterSpacing: "-0.015em",
                    }}
                  >
                    {s.task}
                  </span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <span
                    style={{
                      fontFamily: FONT_MONO,
                      fontSize: 15,
                      color: "#8E8E93",
                    }}
                  >
                    {s.model}
                  </span>
                  <div
                    style={{
                      width: 96,
                      height: 6,
                      borderRadius: 999,
                      backgroundColor: "rgba(255, 255, 255, 0.08)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${fillPct.toFixed(1)}%`,
                        height: "100%",
                        borderRadius: 999,
                        background:
                          "linear-gradient(90deg, #8FA8FF 0%, #5ED8A4 100%)",
                      }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Interactive.Div>

      {/* Beat 2: Verified Apple Silicon Performance Proof */}
      <Interactive.Div
        name="Apple Silicon Benchmarks"
        style={{
          position: "absolute",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 54,
          opacity: beat2Opacity,
          scale: interpolate(frame, [118, 146], [0.94, 1], {
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            easing: EASE_OUT,
            output: "perceptual-scale",
          }),
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 14,
          }}
        >
          <div
            style={{
              fontFamily: FONT_MONO,
              fontSize: 20,
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              color: "#5ED8A4",
            }}
          >
            NATIVE MAC ENGINE · MEASURED ON APPLE SILICON
          </div>
          <div
            style={{
              fontFamily: FONT_DISPLAY,
              fontSize: 66,
              fontWeight: 500,
              letterSpacing: "-0.038em",
              color: "#FFFFFF",
            }}
          >
            Built to stay effortless under load.
          </div>
        </div>

        <div style={{ display: "flex", gap: 36 }}>
          {/* Metric 1: 26 ms */}
          <div
            style={{
              width: 636,
              padding: "46px 48px",
              borderRadius: 28,
              backgroundColor: "#111213",
              border: "1px solid rgba(94, 216, 164, 0.34)",
              boxShadow:
                "0 28px 80px rgba(0, 0, 0, 0.72), 0 0 54px rgba(94, 216, 164, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.08)",
              display: "flex",
              flexDirection: "column",
              gap: 16,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 20,
              }}
            >
              <span
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 108,
                  fontWeight: 500,
                  letterSpacing: "-0.055em",
                  color: "#FFFFFF",
                  lineHeight: 0.95,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {latencyVal}
                <span style={{ fontSize: 52, color: "#5ED8A4", marginLeft: 8 }}>
                  ms
                </span>
              </span>
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 21,
                  fontWeight: 500,
                  color: "#5ED8A4",
                  backgroundColor: "rgba(94, 216, 164, 0.14)",
                  padding: "8px 16px",
                  borderRadius: 999,
                  whiteSpace: "nowrap",
                }}
              >
                −77.6%
              </span>
            </div>
            <div
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 30,
                fontWeight: 500,
                color: "#F6F6F7",
                letterSpacing: "-0.02em",
              }}
            >
              First visible reply
            </div>
            <div
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 21,
                color: "#8E8E93",
              }}
            >
              Down from 116 ms with 10 agents streaming simultaneously
            </div>
          </div>

          {/* Metric 2: -26.9% CPU */}
          <div
            style={{
              width: 636,
              padding: "46px 48px",
              borderRadius: 28,
              backgroundColor: "#111213",
              border: "1px solid rgba(143, 168, 255, 0.34)",
              boxShadow:
                "0 28px 80px rgba(0, 0, 0, 0.72), 0 0 54px rgba(143, 168, 255, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.08)",
              display: "flex",
              flexDirection: "column",
              gap: 16,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 20,
              }}
            >
              <span
                style={{
                  fontFamily: FONT_DISPLAY,
                  fontSize: 108,
                  fontWeight: 500,
                  letterSpacing: "-0.055em",
                  color: "#FFFFFF",
                  lineHeight: 0.95,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                −{cpuDropVal.toFixed(1)}
                <span style={{ fontSize: 52, color: "#8FA8FF", marginLeft: 4 }}>
                  %
                </span>
              </span>
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: 21,
                  fontWeight: 500,
                  color: "#8FA8FF",
                  backgroundColor: "rgba(143, 168, 255, 0.14)",
                  padding: "8px 16px",
                  borderRadius: 999,
                  whiteSpace: "nowrap",
                }}
              >
                10 streams
              </span>
            </div>
            <div
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 30,
                fontWeight: 500,
                color: "#F6F6F7",
                letterSpacing: "-0.02em",
              }}
            >
              Lower app CPU usage
            </div>
            <div
              style={{
                fontFamily: FONT_TEXT,
                fontSize: 21,
                color: "#8E8E93",
              }}
            >
              Shared native stream subscriptions &amp; adaptive Mac scheduling
            </div>
          </div>
        </div>
      </Interactive.Div>
    </AbsoluteFill>
  );
};
