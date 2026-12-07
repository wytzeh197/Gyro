import React from "react";
import { AbsoluteFill, Sequence, interpolate } from "remotion";
import { V5ArtifactsScene } from "./scenes/V5ArtifactsScene";
import { V5ClosingScene } from "./scenes/V5ClosingScene";
import { V5OpeningScene } from "./scenes/V5OpeningScene";
import { V5RolesHardwareScene } from "./scenes/V5RolesHardwareScene";
import { V5SpeedLinesScene } from "./scenes/V5SpeedLinesScene";
import { V5UpgradesCascadeScene } from "./scenes/V5UpgradesCascadeScene";
import { EASE_DECISIVE, WarmLightCanvas, usePacedFrame } from "./ui/v5Stage";

/**
 * Gyro 0.2.0 Launch Film — Single Continuous Studio Cut · 1920x1080 @ 60fps · 35.75s (2145 frames)
 * Paced 8.33% slower (exact 13/12 native 60fps) with pure tactile SFX (no music bed):
 *  - Scene 1 (Opening):      from 0,    dur 289
 *  - Scene 2 (Model Roles):  from 260,  dur 484
 *  - Scene 3 (Speed Lines):  from 715,  dur 419
 *  - Scene 4 (Artifacts):    from 1105, dur 549
 *  - Scene 5 (And More):     from 1625, dur 289
 *  - Scene 6 (Close):        from 1885, dur 260
 */
export const GyroV020Launch: React.FC = () => {
  const frame = usePacedFrame();

  const worldPanX = interpolate(
    frame,
    [0, 88, 240, 380, 640, 690, 780, 1005, 1060, 1130, 1340, 1740, 1980],
    [160, 0, 0, -60, -60, -720, -960, -960, -1480, -1720, -1960, -1960, -1960],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );

  const worldPanY = interpolate(
    frame,
    [0, 1020, 1485, 1535, 1740, 1980],
    [0, 0, 0, 260, 260, 260],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: EASE_DECISIVE,
    },
  );

  const worldZoom = interpolate(
    frame,
    [0, 240, 268, 1725, 1770, 1980],
    [1.0, 1.0, 1.08, 1.0, 1.06, 1.12],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    },
  );

  const coolStrength = interpolate(frame, [0, 1720, 1940], [0.125, 0.12, 0.16], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const warmStrength = interpolate(frame, [0, 1720, 1940], [0.105, 0.105, 0.145], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ backgroundColor: "#F8F8F6", overflow: "hidden" }}>
      <WarmLightCanvas
        phaseOffset={0}
        coolStrength={coolStrength}
        warmStrength={warmStrength}
        parallaxX={worldPanX}
        parallaxY={worldPanY}
        zoomParallax={worldZoom}
      />

      <Sequence name="1. Opening" from={0} durationInFrames={289}>
        <V5OpeningScene standalone={false} />
      </Sequence>

      <Sequence name="2. Model Roles Hardware" from={260} durationInFrames={484}>
        <V5RolesHardwareScene standalone={false} />
      </Sequence>

      <Sequence name="3. Speed Lines (4.5x)" from={715} durationInFrames={419}>
        <V5SpeedLinesScene standalone={false} />
      </Sequence>

      <Sequence name="4. Artifacts — Fly-In & Real App" from={1105} durationInFrames={549}>
        <V5ArtifactsScene standalone={false} />
      </Sequence>

      <Sequence name="5. And More Upgrades" from={1625} durationInFrames={289}>
        <V5UpgradesCascadeScene standalone={false} />
      </Sequence>

      <Sequence name="6. Closing Card" from={1885} durationInFrames={260}>
        <V5ClosingScene standalone={false} />
      </Sequence>
    </AbsoluteFill>
  );
};
