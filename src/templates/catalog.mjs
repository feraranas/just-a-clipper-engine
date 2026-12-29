import defaults from "./classic/defaults.json" with { type: "json" };

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
const freeze = (value) => {
  if (Array.isArray(value)) {
    for (const item of value) freeze(item);
    return Object.freeze(value);
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) freeze(item);
    return Object.freeze(value);
  }
  return value;
};

export const classicDefaults = freeze(defaults);

const catalog = freeze([
  {
    id: "classic",
    version: "1",
    label: "Classic",
    name: "Classic V1",
    description:
      "A thumbnail, title, sinusoidal animation, and timed transcript with the original speaker's audio.",
    supportedInput: "public-youtube-url",
    defaultVariationId: "default",
    variations: [
      {
        id: "default",
        label: "Default",
        description: "The preserved Classic V1 design.",
        treatment: { id: "audiogram-basic", version: "1" },
        compositionId: "AudiogramBasic",
        preset: "default",
        theme: {
          bg: "#000000",
          surface: "#141414",
          accent: "#6B6B6B",
          text: "#ffffff",
        },
      },
    ],
  },
  {
    id: "editorial-kinetic",
    version: "1",
    label: "Editorial Kinetic",
    name: "Editorial Kinetic V1",
    description:
      "Blurred Ken Burns backdrop, frosted glass episode card, spring-pop kinetic captions, and a 32-band audio equalizer inside the Instagram Reels safe zone.",
    supportedInput: "public-youtube-url",
    defaultVariationId: "obsidian-gold",
    variations: [
      {
        id: "obsidian-gold",
        label: "Obsidian Gold",
        description: "Deep obsidian glass card with warm gold kinetic caption pills.",
        treatment: { id: "editorial-kinetic-obsidian-gold", version: "1" },
        compositionId: "EditorialKinetic",
        preset: "obsidian-gold",
        theme: {
          bg: "#0b0c10",
          surface: "#161922",
          accent: "#f4c15d",
          text: "#f8f6f0",
        },
      },
      {
        id: "paper-editorial",
        label: "Paper Editorial",
        description: "Warm archival paper palette with espresso ink and terracotta highlights.",
        treatment: { id: "editorial-kinetic-paper-editorial", version: "1" },
        compositionId: "EditorialKinetic",
        preset: "paper-editorial",
        theme: {
          bg: "#f5efe4",
          surface: "#fffcf6",
          accent: "#c8553d",
          text: "#191714",
        },
      },
      {
        id: "electric-cobalt",
        label: "Electric Cobalt",
        description: "Deep midnight navy with electric cobalt highlights and cyan spectrum bars.",
        treatment: { id: "editorial-kinetic-electric-cobalt", version: "1" },
        compositionId: "EditorialKinetic",
        preset: "electric-cobalt",
        theme: {
          bg: "#070d1b",
          surface: "#0f1a33",
          accent: "#4f8cff",
          text: "#f8fafc",
        },
      },
    ],
  },
  {
    id: "quote-cinema",
    version: "1",
    label: "Quote Cinema",
    name: "Quote Cinema V1",
    description:
      "Circular cover medallion with concentric audio-reactive pulsing halo rings, editorial serif pull-quote captions, and mirrored horizon equalizer.",
    supportedInput: "public-youtube-url",
    defaultVariationId: "midnight-neon",
    variations: [
      {
        id: "midnight-neon",
        label: "Midnight Neon",
        description: "Obsidian cinema spotlight with cyan and violet audio-reactive halos.",
        treatment: { id: "quote-cinema-midnight-neon", version: "1" },
        compositionId: "QuoteCinema",
        preset: "midnight-neon",
        theme: {
          bg: "#07080d",
          surface: "#111624",
          accent: "#38bdf8",
          text: "#f1f5f9",
        },
      },
      {
        id: "warm-amber",
        label: "Warm Amber",
        description: "Deep espresso spotlight with warm amber halo and glowing cream serif captions.",
        treatment: { id: "quote-cinema-warm-amber", version: "1" },
        compositionId: "QuoteCinema",
        preset: "warm-amber",
        theme: {
          bg: "#110c09",
          surface: "#1e1610",
          accent: "#f59e0b",
          text: "#faf3e6",
        },
      },
    ],
  },
  {
    id: "wave-ribbon",
    version: "1",
    label: "Wave Ribbon",
    name: "Wave Ribbon V1",
    description:
      "Swiss editorial grid layout paired with three phase-shifted FFT-driven SVG bezier audio ribbons and crisp lower-third captions.",
    supportedInput: "public-youtube-url",
    defaultVariationId: "aurora",
    variations: [
      {
        id: "aurora",
        label: "Aurora",
        description: "Deep slate canvas with layered emerald, cyan, and indigo audio ribbons.",
        treatment: { id: "wave-ribbon-aurora", version: "1" },
        compositionId: "WaveRibbon",
        preset: "aurora",
        theme: {
          bg: "#070c14",
          surface: "#0f172a",
          accent: "#34d399",
          text: "#f8fafc",
        },
      },
      {
        id: "swiss-mono",
        label: "Swiss Mono",
        description: "Architectural warm-white Swiss grid with stark ink and vermilion accent ribbons.",
        treatment: { id: "wave-ribbon-swiss-mono", version: "1" },
        compositionId: "WaveRibbon",
        preset: "swiss-mono",
        theme: {
          bg: "#f4f2ec",
          surface: "#ffffff",
          accent: "#e13924",
          text: "#111111",
        },
      },
    ],
  },
]);

export const listTemplates = () => catalog;

/**
 * @param {Record<string, any>} [input]
 */
export const resolveTemplateSelection = (input = {}) => {
  const available = catalog
    .flatMap((t) => t.variations.map((v) => `${t.id} / ${t.version} / ${v.id}`))
    .join(", ");
  const invalid = () =>
    Object.assign(
      new Error(`Unknown template selection. Available: ${available}.`),
      { code: "INVALID_TEMPLATE_SELECTION" },
    );
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw invalid();
  const allowed = ["templateId", "templateVersion", "variationId"];
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw invalid();

  const templateId =
    input.templateId === undefined ? "classic" : input.templateId;
  const templateVersion =
    input.templateVersion === undefined ? "1" : input.templateVersion;
  if (
    typeof templateId !== "string" ||
    !templateId ||
    typeof templateVersion !== "string" ||
    !templateVersion
  ) {
    throw invalid();
  }

  const template = catalog.find(
    (t) => t.id === templateId && t.version === templateVersion,
  );
  if (!template) throw invalid();

  const variationId =
    input.variationId === undefined
      ? template.defaultVariationId
      : input.variationId;
  if (typeof variationId !== "string" || !variationId) throw invalid();

  const variation = template.variations.find((v) => v.id === variationId);
  if (!variation) throw invalid();

  return {
    selection: {
      templateId: template.id,
      templateVersion: template.version,
      variationId: variation.id,
    },
    treatment: { ...variation.treatment },
    compositionId: variation.compositionId,
    renderKey: `${variation.treatment.id}@${variation.treatment.version}`,
  };
};
