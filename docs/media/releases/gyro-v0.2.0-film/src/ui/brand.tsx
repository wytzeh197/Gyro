import React from "react";
import { loadFont } from "@remotion/fonts";
import { Easing, interpolate, staticFile } from "remotion";

loadFont({
  family: "Geist",
  url: staticFile("geist-latin.woff2"),
  weight: "100 900",
});
loadFont({
  family: "Geist Mono",
  url: staticFile("geist-mono-latin.woff2"),
  weight: "100 900",
});
loadFont({
  family: "Inter Tight",
  url: staticFile("inter-tight-latin.woff2"),
  weight: "100 900",
});
loadFont({
  family: "Inter",
  url: staticFile("inter-latin.woff2"),
  weight: "100 900",
});

export const FONT_DISPLAY = "'Geist', 'Inter Tight', system-ui, sans-serif";
export const FONT_TEXT = "'Geist', 'Inter', system-ui, sans-serif";
export const FONT_MONO = "'Geist Mono', 'SF Mono', Menlo, monospace";

export const EASE_OUT = Easing.bezier(0.16, 1, 0.3, 1);
export const EASE_IN_OUT = Easing.bezier(0.65, 0, 0.35, 1);
export const EASE_SWIFT = Easing.bezier(0.22, 1, 0.36, 1);

export const GYRO = {
  obsidian: "#060607",
  stage: "#0B0B0C",
  app: "#1E1E1D",
  sidebar: "#212120",
  surface: "#2A2A29",
  surfaceRaised: "#2E2E2D",
  border: "rgba(255, 255, 255, 0.13)",
  borderSoft: "rgba(255, 255, 255, 0.07)",
  text: "#F6F6F7",
  muted: "#A1A1A6",
  faint: "#6E6E73",
  cobalt: "#8FA8FF",
  cobaltDeep: "#2056EE",
  coral: "#FF7150",
  emerald: "#5ED8A4",
  amber: "#F4BF5A",
  violet: "#BC83FF",
  danger: "#FF8995",
} as const;

export type ThemePresetPreview = {
  id: string;
  label: string;
  mode: "dark" | "light";
  app: string;
  sidebar: string;
  surface: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  added: string;
  removed: string;
  attention: string;
};

// Exact presets from packages/ui/src/theme/presets.ts
export const THEME_PRESETS: ThemePresetPreview[] = [
  {
    id: "gyro-dark",
    label: "Gyro Dark",
    mode: "dark",
    app: "#1E1E1D",
    sidebar: "#181817",
    surface: "#2A2A29",
    border: "rgba(255, 255, 255, 0.11)",
    text: "#F6F6F7",
    muted: "#A8A8AD",
    accent: "#8FA8FF",
    added: "#5ED8A4",
    removed: "#FF8995",
    attention: "#FF7150",
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    mode: "dark",
    app: "#1A1B26",
    sidebar: "#15161E",
    surface: "#24283B",
    border: "rgba(192, 202, 245, 0.12)",
    text: "#C0CAF5",
    muted: "#7A84A8",
    accent: "#7AA2F7",
    added: "#9ECE6A",
    removed: "#F7768E",
    attention: "#E0AF68",
  },
  {
    id: "catppuccin",
    label: "Catppuccin",
    mode: "dark",
    app: "#1E1E2E",
    sidebar: "#181825",
    surface: "#313244",
    border: "rgba(205, 214, 244, 0.12)",
    text: "#CDD6F4",
    muted: "#9399B2",
    accent: "#CBA6F7",
    added: "#A6E3A1",
    removed: "#F38BA8",
    attention: "#FAB387",
  },
  {
    id: "gyro-light",
    label: "Gyro Light",
    mode: "light",
    app: "#F9F8F7",
    sidebar: "#F2F1EF",
    surface: "#FFFFFF",
    border: "rgba(20, 20, 22, 0.10)",
    text: "#18181A",
    muted: "#64646A",
    accent: "#315BCA",
    added: "#20764D",
    removed: "#A6314B",
    attention: "#BD422C",
  },
];

// Official 4-blade Gyro mark from apps/desktop/src-tauri/icons/menubar/gyro-idle.svg
const BLADES = [
  {
    d: "M600,234 L858,234 C901.9,233.1 941,272 940,316 L940,534 C941.5,559.8 917.9,582.1 893,582 L837,582 C813.1,581.6 792.9,572.3 776,555 L556,319 C547.5,309.4 542,298.6 543,285 C542.7,255.4 572.2,233.8 600,234 Z",
    ox: 70,
    oy: -90,
  },
  {
    d: "M466,347 C470.4,343 478.1,343.1 483,346 L583,457 C593.9,471.5 601.9,487.2 600,507 L600,551 C601.4,574.3 589.2,592 573,608 L396,761 C385.2,770.3 371.9,773.7 357,773 L248,774 C227.8,773.7 208.8,756.8 209,736 L209,617 C209.9,587.1 221.7,560.3 246,541 L466,347 Z",
    ox: -90,
    oy: -40,
  },
  {
    d: "M927,610 L1055,610 C1077.3,609.5 1096.9,629.7 1096,652 L1097,750 C1097.3,773.2 1086.9,793.3 1069,808 L842,996 C837.7,1000.7 830.5,999 826,996 L721,882 C713.2,871.7 706.2,860.9 707,847 L707,812 C706.9,787.2 720.4,768.1 739,751 L879,626 C892.8,615.4 908.4,609 927,610 Z",
    ox: 90,
    oy: 50,
  },
  {
    d: "M437,778 L474,778 C502,776.7 524.6,788.6 544,808 L733,1007 C741.1,1014.6 743.9,1024.5 745,1035 C744.9,1061.1 721.3,1082.8 695,1081 L474,1081 C433.6,1082.2 398.5,1045.9 399,1006 L399,813 C398.7,793.3 416.2,775.3 437,778 Z",
    ox: -70,
    oy: 90,
  },
];

export const GyroMark: React.FC<{
  size?: number;
  color?: string;
  /** 0 = disassembled, 1 = locked in place */
  assemble?: number;
  spinDeg?: number;
}> = ({ size = 96, color = "#FFFFFF", assemble = 1, spinDeg = 0 }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="148 152 1010 1010"
      style={{ overflow: "visible", display: "block" }}
    >
      <g transform={`rotate(${spinDeg} 653 657)`}>
        {BLADES.map((blade, idx) => {
          const stagger = idx * 0.06;
          const t = Math.max(
            0,
            Math.min(1, (assemble - stagger) / (1 - stagger)),
          );
          const dx = (1 - t) * blade.ox;
          const dy = (1 - t) * blade.oy;
          return (
            <path
              key={idx}
              d={blade.d}
              fill={color}
              opacity={0.15 + 0.85 * t}
              transform={`translate(${dx.toFixed(2)} ${dy.toFixed(2)})`}
            />
          );
        })}
      </g>
    </svg>
  );
};

export type ProviderId =
  | "anthropic"
  | "openai"
  | "gemini"
  | "ollama"
  | "xai"
  | "deepseek";

export const ProviderMark: React.FC<{
  provider: ProviderId;
  size?: number;
  lightSurface?: boolean;
}> = ({ provider, size = 24, lightSurface = false }) => {
  if (provider === "anthropic") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" style={{ display: "block" }}>
        <path
          fill="#E57A54"
          d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"
        />
      </svg>
    );
  }

  if (provider === "openai") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" style={{ display: "block" }}>
        <path
          fill={lightSurface ? "#18181A" : "#F6F6F7"}
          d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654 2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"
        />
      </svg>
    );
  }

  if (provider === "gemini") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" style={{ display: "block" }}>
        <defs>
          <linearGradient id="gem-grad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#60A5FA" />
            <stop offset="50%" stopColor="#8FA8FF" />
            <stop offset="100%" stopColor="#C084FC" />
          </linearGradient>
        </defs>
        <path
          fill="url(#gem-grad)"
          d="M12 1.5C12.7 7.6 16.4 11.3 22.5 12C16.4 12.7 12.7 16.4 12 22.5C11.3 16.4 7.6 12.7 1.5 12C7.6 11.3 11.3 7.6 12 1.5Z"
        />
      </svg>
    );
  }

  if (provider === "xai") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" style={{ display: "block" }}>
        <path
          fill={lightSurface ? "#18181A" : "#E6E6EA"}
          fillRule="evenodd"
          d="M9.27 15.29 17.248 9.393c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 0 0-1.829-1A8.975 8.975 0 0 0 5.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"
        />
      </svg>
    );
  }

  if (provider === "deepseek") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" style={{ display: "block" }}>
        <circle cx="12" cy="12" r="9.5" fill="#4D6BFE" opacity="0.22" />
        <path
          fill="#6E8BFF"
          d="M12 4.5C7.8 4.5 4.5 7.7 4.5 12c0 3.7 2.8 6.8 6.5 7.4 2.4.4 5.2-.6 6.9-2.8 1.1-1.5 1.6-3.2 1.6-4.6 0-4.3-3.3-7.5-7.5-7.5zm2.4 9.1c-1.1 1.2-2.7 1.6-4.2 1.1-1.2-.4-2.1-1.5-2.1-2.8 0-1.6 1.3-2.9 2.9-2.9 1.1 0 2.1.6 2.6 1.5.5-.1 1.1-.1 1.6.2.4.3.2 1.8-.8 2.9z"
        />
      </svg>
    );
  }

  // Ollama
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ display: "block" }}>
      <rect
        x="4"
        y="4"
        width="16"
        height="16"
        rx="5"
        fill="none"
        stroke={lightSurface ? "#18181A" : "#D4D4D8"}
        strokeWidth="2"
      />
      <circle cx="9.5" cy="11.5" r="1.4" fill={lightSurface ? "#18181A" : "#F6F6F7"} />
      <circle cx="14.5" cy="11.5" r="1.4" fill={lightSurface ? "#18181A" : "#F6F6F7"} />
      <path
        d="M10 15.2c1.1.9 2.9.9 4 0"
        stroke={lightSurface ? "#18181A" : "#F6F6F7"}
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
};

export const StudioCursor: React.FC<{
  x: number;
  y: number;
  opacity?: number;
  clickProgress?: number; // 0 -> 1 over click duration
}> = ({ x, y, opacity = 1, clickProgress = 0 }) => {
  const pressScale =
    clickProgress > 0 && clickProgress < 1
      ? interpolate(clickProgress, [0, 0.28, 0.65, 1], [1, 0.84, 1.04, 1], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : 1;
  const rippleScale =
    clickProgress > 0 && clickProgress < 1
      ? interpolate(clickProgress, [0, 1], [0.2, 2.3], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: EASE_OUT,
        })
      : 0;
  const rippleOpacity =
    clickProgress > 0 && clickProgress < 1
      ? interpolate(clickProgress, [0, 0.15, 1], [0, 0.75, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      : 0;

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        translate: `${x}px ${y}px`,
        opacity,
        pointerEvents: "none",
        zIndex: 50,
      }}
    >
      {rippleOpacity > 0.01 && (
        <div
          style={{
            position: "absolute",
            left: -26,
            top: -26,
            width: 52,
            height: 52,
            borderRadius: "50%",
            border: "2.5px solid #8FA8FF",
            boxShadow: "0 0 22px rgba(143, 168, 255, 0.55)",
            scale: `${rippleScale}`,
            opacity: rippleOpacity,
          }}
        />
      )}
      <svg
        width="44"
        height="44"
        viewBox="0 0 36 36"
        style={{
          scale: `${pressScale}`,
          transformOrigin: "4px 4px",
          filter: "drop-shadow(0 8px 18px rgba(0, 0, 0, 0.55))",
        }}
      >
        <path
          d="M5 3.5 L29 14.8 L18.4 18.2 L14.8 29 Z"
          fill="#6C8EFF"
          stroke="#FFFFFF"
          strokeWidth="2.4"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
};
