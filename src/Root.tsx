import { Explainer, type ExplainerProps } from "./Explainer/Main";
import explainerSample from "./Explainer/sample.json";
import { LipSyncCloseup } from "./PresenterDemo/LipSyncCloseup";
import { PresenterDemo } from "./PresenterDemo/Main";
import presenterTiming from "./PresenterDemo/timing.json";
import liamTiming from "./PresenterDemo/liam-scene-timing.json";
import "./index.css";
import { ALL_FORMATS, Input, UrlSource } from "mediabunny";
import { Composition, Folder, staticFile } from "remotion";
import { AudiogramBasic } from "./Audiogram/Main";
import { audiogramSchema } from "./Audiogram/schema";
import { getSubtitles } from "./helpers/fetch-captions";
import { classicDefaults, listTemplates } from "./templates/catalog.mjs";
import { FPS } from "./helpers/ms-to-frame";
import { EditorialKinetic } from "./templates/broadcast/EditorialKinetic";
import { QuoteCinema } from "./templates/broadcast/QuoteCinema";
import { WaveRibbon } from "./templates/broadcast/WaveRibbon";
import {
  broadcastAudiogramSchema,
  type BroadcastAudiogramProps,
} from "./templates/broadcast/shared";

const calculateBroadcastMetadata = async ({
  props,
}: {
  props: BroadcastAudiogramProps;
}) => {
  const captions = await getSubtitles(staticFile(props.captionsFileName));
  const input = new Input({
    source: new UrlSource(staticFile(props.audioFileName)),
    formats: ALL_FORMATS,
  });

  try {
    const durationInSeconds = await input.computeDuration();
    return {
      durationInFrames: Math.ceil(durationInSeconds * FPS),
      props: {
        ...props,
        captions,
      },
    };
  } finally {
    input.dispose();
  }
};

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="AnimatedExplainer"
        component={Explainer}
        width={720}
        height={1280}
        fps={24}
        durationInFrames={Math.ceil(explainerSample.duration * 24)}
        defaultProps={explainerSample as ExplainerProps}
        calculateMetadata={({ props }) => ({
          durationInFrames: Math.ceil(props.duration * 24),
        })}
      />
      <Folder name="Presenter-comparison">
        <Composition
          id="LiamLikeness20"
          component={PresenterDemo}
          width={720}
          height={1280}
          fps={24}
          durationInFrames={Math.ceil(liamTiming.duration * 24)}
          defaultProps={{ talking: true, liam: true, likeness: true }}
        />
        <Composition
          id="LiamOriginalStatic"
          component={PresenterDemo}
          width={720}
          height={1280}
          fps={24}
          durationInFrames={Math.ceil(liamTiming.duration * 24)}
          defaultProps={{ talking: false, liam: true }}
        />
        <Composition
          id="LiamOriginalTalking"
          component={PresenterDemo}
          width={720}
          height={1280}
          fps={24}
          durationInFrames={Math.ceil(liamTiming.duration * 24)}
          defaultProps={{ talking: true, liam: true }}
        />
        <Composition
          id="LiamLipSyncCloseup"
          component={LipSyncCloseup}
          width={720}
          height={1280}
          fps={24}
          durationInFrames={240}
        />
        <Composition
          id="PresenterStatic"
          component={PresenterDemo}
          width={720}
          height={1280}
          fps={24}
          durationInFrames={Math.ceil(presenterTiming.duration * 24)}
          defaultProps={{ talking: false }}
        />
        <Composition
          id="PresenterTalking"
          component={PresenterDemo}
          width={720}
          height={1280}
          fps={24}
          durationInFrames={Math.ceil(presenterTiming.duration * 24)}
          defaultProps={{ talking: true }}
        />
      </Folder>
      <Folder name={listTemplates()[0].label}>
        <Composition
          id="AudiogramBasic"
          component={AudiogramBasic}
          width={1080}
          height={1920}
          schema={audiogramSchema}
          defaultProps={{
            // audio settings
            audioFileName: "dialogue.wav",
            // podcast data
            title: "Ep 550 - Supper Club × Remotion React",
            coverImageFileName: "podcast-cover.jpeg",
            captions: null,
            captionsFileName: "captions.json",
            ...classicDefaults,
          }}
          // Determine the length of the video based on the duration of the audio file
          calculateMetadata={async ({ props }) => {
            const captions = await getSubtitles(
              staticFile(props.captionsFileName),
            );
            const input = new Input({
              source: new UrlSource(staticFile(props.audioFileName)),
              formats: ALL_FORMATS,
            });

            try {
              const durationInSeconds = await input.computeDuration();
              return {
                durationInFrames: Math.ceil(durationInSeconds * FPS),
                props: {
                  ...props,
                  captions,
                },
              };
            } finally {
              input.dispose();
            }
          }}
          fps={FPS}
        />
      </Folder>
      <Folder name="Broadcast-Suite">
        <Composition
          id="EditorialKinetic"
          component={EditorialKinetic}
          width={1080}
          height={1920}
          fps={FPS}
          schema={broadcastAudiogramSchema}
          defaultProps={{
            title: "Ep 550 - Supper Club × Remotion React",
            subtitle: "EDITORIAL KINETIC",
            audioFileName: "dialogue.wav",
            captionsFileName: "captions.json",
            coverImageFileName: "podcast-cover.jpeg",
            captions: null,
            preset: "obsidian-gold",
            showSafeZone: false,
          }}
          calculateMetadata={calculateBroadcastMetadata}
        />
        <Composition
          id="QuoteCinema"
          component={QuoteCinema}
          width={1080}
          height={1920}
          fps={FPS}
          schema={broadcastAudiogramSchema}
          defaultProps={{
            title: "Ep 550 - Supper Club × Remotion React",
            subtitle: "QUOTE CINEMA",
            audioFileName: "dialogue.wav",
            captionsFileName: "captions.json",
            coverImageFileName: "podcast-cover.jpeg",
            captions: null,
            preset: "midnight-neon",
            showSafeZone: false,
          }}
          calculateMetadata={calculateBroadcastMetadata}
        />
        <Composition
          id="WaveRibbon"
          component={WaveRibbon}
          width={1080}
          height={1920}
          fps={FPS}
          schema={broadcastAudiogramSchema}
          defaultProps={{
            title: "Ep 550 - Supper Club × Remotion React",
            subtitle: "WAVE RIBBON",
            audioFileName: "dialogue.wav",
            captionsFileName: "captions.json",
            coverImageFileName: "podcast-cover.jpeg",
            captions: null,
            preset: "aurora",
            showSafeZone: false,
          }}
          calculateMetadata={calculateBroadcastMetadata}
        />
      </Folder>
    </>
  );
};
