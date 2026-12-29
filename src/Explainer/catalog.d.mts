import { z } from "zod";
export type SceneKind =
  | "comparison"
  | "process"
  | "branch"
  | "metric"
  | "timeline"
  | "quote"
  | "bars"
  | "checklist";
export type Scene = {
  segmentId: string;
  kind: SceneKind;
  version: 1;
  title: string;
  items: string[];
};
export const SCENE_KINDS: readonly SceneKind[];
export const sceneSchema: z.ZodType<Scene>;
export const scenePlanSchema: z.ZodType<{ scenes: Scene[] }>;
export function validateScenePlan(
  plan: unknown,
  script: { segments: { id: string; text: string }[] },
): { scenes: Scene[] };
export function listSceneBlocks(): {
  id: SceneKind;
  version: number;
  purpose: string;
  minItems: number;
  maxItems: number;
}[];
