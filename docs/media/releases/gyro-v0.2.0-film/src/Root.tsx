import React from "react";
import { Composition, Folder } from "remotion";
import { GyroV020Launch } from "./GyroV020Launch";
import { V5ArtifactsScene } from "./scenes/V5ArtifactsScene";
import { V5ClosingScene } from "./scenes/V5ClosingScene";
import { V5OpeningScene } from "./scenes/V5OpeningScene";
import { V5RolesHardwareScene } from "./scenes/V5RolesHardwareScene";
import { V5SpeedLinesScene } from "./scenes/V5SpeedLinesScene";
import { V5UpgradesCascadeScene } from "./scenes/V5UpgradesCascadeScene";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="GyroV020Launch"
        component={GyroV020Launch}
        durationInFrames={2145}
        fps={60}
        width={1920}
        height={1080}
      />
      <Folder name="Scenes">
        <Composition
          id="Opening"
          component={V5OpeningScene}
          durationInFrames={289}
          fps={60}
          width={1920}
          height={1080}
        />
        <Composition
          id="ModelRolesHardware"
          component={V5RolesHardwareScene}
          durationInFrames={484}
          fps={60}
          width={1920}
          height={1080}
        />
        <Composition
          id="SpeedComparison"
          component={V5SpeedLinesScene}
          durationInFrames={419}
          fps={60}
          width={1920}
          height={1080}
        />
        <Composition
          id="VersionedArtifacts"
          component={V5ArtifactsScene}
          durationInFrames={549}
          fps={60}
          width={1920}
          height={1080}
        />
        <Composition
          id="UpgradesCascade"
          component={V5UpgradesCascadeScene}
          durationInFrames={289}
          fps={60}
          width={1920}
          height={1080}
        />
        <Composition
          id="ClosingCard"
          component={V5ClosingScene}
          durationInFrames={260}
          fps={60}
          width={1920}
          height={1080}
        />
      </Folder>
    </>
  );
};
