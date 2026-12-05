// Registered production art, referenced from a film timeline by key (a set's `plate`, a character's `art`, a prop's
// `art`). The registry says what each picture is and where its parts are, so drawing code never guesses from a film's
// text. The public build keeps the scene keys for compatibility and uses procedural art.

export type Rect = readonly [sx: number, sy: number, sw: number, sh: number];
export type PlateSpec = {
  readonly file: string;
  // the plate's width in set units, and the height (0 top … 1 bottom) of its ground line, where set y = 0
  readonly width: number;
  readonly ground: number;
  // set x shown at the plate's horizontal centre
  readonly centreX: number;
  // doorways painted on the plate, in set units: the left edge's x and the opening's size. A door prop hung there
  // (same x and size) is drawn as its panel only; the painting supplies the frame and the room behind it
  readonly doorways?: readonly { readonly x: number; readonly width: number; readonly height: number }[];
};
export type CharacterSheet = {
  readonly file: string;
  // the painted head and the costume torso on the sheet (source pixels)
  readonly head: Rect;
  readonly torso: Rect;
  // eyes and mouth in head-rect pixels: centre and radii; the mouth's centre and width
  readonly eyes: readonly { readonly x: number; readonly y: number; readonly rx: number; readonly ry: number }[];
  readonly mouth: { readonly x: number; readonly y: number; readonly w: number };
  // acting parts in head-rect pixels: each brow's strip (centre and size), redrawn shifted to raise or furrow it, and
  // each iris (centre and radius, same order as `eyes`), redrawn shifted to follow the gaze over the eye white
  readonly brows: readonly { readonly x: number; readonly y: number; readonly w: number; readonly h: number }[];
  readonly irises: readonly { readonly x: number; readonly y: number; readonly r: number }[];
  readonly white: string;
  // colours for drawing over the painting: eyelid skin, lash line, and the sleeves/trousers that match the costume
  readonly skin: string;
  readonly lash: string;
  readonly sleeve: readonly [light: string, mid: string, dark: string];
  readonly coat: string;
  // the head seen from the front: a transparent picture (bundled file) drawn in the middle of a turn, and its eyes and
  // mouth in that picture's pixels, so it blinks and speaks like the side head
  readonly front?: { readonly file: string; readonly eyes: CharacterSheet["eyes"]; readonly mouth: CharacterSheet["mouth"]; readonly skin: string; readonly torso?: string };
  // the back of the head (a transparent picture, same framing as the front), drawn walking away into a doorway
  readonly back?: { readonly file: string; readonly torso?: string };
};
export type PictureSpec = { readonly file: string };

export const PLATES: Readonly<Record<string, PlateSpec>> = {
  "riverside-street": { file: "riverside-street.jpg", width: 2.6, ground: 0.86, centreX: 0 },
  "window-room": { file: "window-room.jpg", width: 2.2, ground: 0.8, centreX: 0 },
  // a frontal house wall with an empty doorway on its sill (set x -0.6 … 0.92, 0.33 of street below): the opening is
  // 0.15 × 0.37 with its left edge at set x 0, so a door prop `at: [0, 0]` with `size: [0.15, 0.37]` hangs exactly in it
  "doorway-street": { file: "doorway-street.jpg", width: 1.5233, ground: 0.6435, centreX: 0.172, doorways: [{ x: 0, width: 0.15, height: 0.37 }] },
};
export const SHEETS: Readonly<Record<string, CharacterSheet>> = {
  traveler: {
    file: "traveler.png",
    front: { file: "traveler-front.png", eyes: [{ x: 140, y: 182, rx: 22, ry: 10 }, { x: 228, y: 183, rx: 22, ry: 10 }], mouth: { x: 182, y: 266, w: 44 }, skin: "#c47a45", torso: "traveler-front-torso.png" },
    back: { file: "traveler-back.png", torso: "traveler-back-torso.png" },
    head: [0, 0, 387, 328],
    torso: [540, 0, 306, 450],
    eyes: [{ x: 222, y: 172, rx: 26, ry: 12 }, { x: 290, y: 178, rx: 15, ry: 10 }],
    mouth: { x: 262, y: 250, w: 44 },
    brows: [{ x: 217, y: 149, w: 72, h: 16 }, { x: 290, y: 160, w: 40, h: 14 }],
    irises: [{ x: 224, y: 172, r: 9 }, { x: 291, y: 180, r: 7 }],
    white: "#e6d3bf",
    skin: "#d49867",
    lash: "#3a2416",
    sleeve: ["#c9955f", "#8f5f38", "#4a2f1c"],
    coat: "#984827",
  },
  friend: {
    file: "friend.png",
    front: { file: "friend-front.png", eyes: [{ x: 97, y: 160, rx: 17, ry: 8 }, { x: 175, y: 160, rx: 17, ry: 8 }], mouth: { x: 136, y: 240, w: 40 }, skin: "#8f5530", torso: "friend-front-torso.png" },
    back: { file: "friend-back.png", torso: "friend-back-torso.png" },
    head: [36, 0, 262, 267],
    torso: [612, 0, 192, 300],
    eyes: [{ x: 152, y: 145, rx: 24, ry: 9 }, { x: 214, y: 132, rx: 15, ry: 8 }],
    mouth: { x: 191, y: 194, w: 47 },
    // In close-up, moving these painted features exposes the brushwork at their edges.
    brows: [],
    irises: [],
    white: "#d7bc96",
    skin: "#b17b4f",
    lash: "#39271e",
    sleeve: ["#7d758b", "#514759", "#30293a"],
    coat: "#514759",
  },
};
export const PICTURES: Readonly<Record<string, PictureSpec>> = {
  "catching-hand": { file: "catching-hand.png" },
  "folded-letter": { file: "folded-letter.png" },
  // a print of the room, cut from its plate
  "window-room": { file: "window-room.jpg" },
};

export type FilmArt = {
  readonly plates: ReadonlyMap<string, { readonly spec: PlateSpec; readonly image: CanvasImageSource & { readonly naturalWidth: number; readonly naturalHeight: number } }>;
  readonly sheets: ReadonlyMap<string, { readonly spec: CharacterSheet; readonly image: CanvasImageSource; readonly front?: HTMLImageElement; readonly back?: HTMLImageElement; readonly frontTorso?: HTMLImageElement; readonly backTorso?: HTMLImageElement }>;
  readonly pictures: ReadonlyMap<string, CanvasImageSource & { readonly naturalWidth: number; readonly naturalHeight: number }>;
};

// Only distribute files whose provenance and redistribution permission have been reviewed.
const bundledArt: ReadonlySet<string> = new Set();

// Decodes the art a film references. A key that is not registered, or a file that fails to decode, is simply absent:
// the renderer then draws that set, character or prop procedurally.
export async function loadFilmArt(keys: { readonly plates?: readonly string[]; readonly sheets?: readonly string[]; readonly pictures?: readonly string[] }): Promise<FilmArt> {
  const decode = async (file: string) => {
    if (!bundledArt.has(file)) throw new Error("Scene art is not bundled.");
    const image = new Image();
    image.src = `/film-art/${file}`;
    await image.decode();
    return image;
  };
  const plates = new Map<string, { spec: PlateSpec; image: HTMLImageElement }>();
  const sheets = new Map<string, { spec: CharacterSheet; image: HTMLImageElement; front?: HTMLImageElement; back?: HTMLImageElement; frontTorso?: HTMLImageElement; backTorso?: HTMLImageElement }>();
  const pictures = new Map<string, HTMLImageElement>();
  await Promise.all([
    ...(keys.plates ?? []).map(async (k) => {
      const spec = PLATES[k];
      if (spec) await decode(spec.file).then((image) => plates.set(k, { spec, image }), () => undefined);
    }),
    ...(keys.sheets ?? []).map(async (k) => {
      const spec = SHEETS[k];
      if (!spec) return;
      // the front and back views are optional: without one (or if it fails to decode) the profile is drawn instead
      const optional = (file: string | undefined) => (file ? decode(file).catch(() => undefined) : undefined);
      const [image, front, back, frontTorso, backTorso] = await Promise.all([decode(spec.file).catch(() => undefined), optional(spec.front?.file), optional(spec.back?.file), optional(spec.front?.torso), optional(spec.back?.torso)]);
      if (image) sheets.set(k, { spec, image, ...(front && { front }), ...(back && { back }), ...(frontTorso && { frontTorso }), ...(backTorso && { backTorso }) });
    }),
    ...(keys.pictures ?? []).map(async (k) => {
      const spec = PICTURES[k];
      if (spec) await decode(spec.file).then((image) => pictures.set(k, image), () => undefined);
    }),
  ]);
  return { plates, sheets, pictures };
}
