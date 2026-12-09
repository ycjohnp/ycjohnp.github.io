import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const projects = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/projects' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      /** A few words saying what it is, shown after the title, e.g. "7-DOF robotic arm". */
      tagline: z.string(),
      /** One or two sentences for the project list. */
      summary: z.string(),
      /** Where and when, e.g. "Terra Labs, spring 2026". */
      context: z.string(),
      /** Lower numbers come first. */
      order: z.number(),
      /** Show in the project list on the home page. */
      featured: z.boolean().default(false),
      cover: image().optional(),
      coverAlt: z.string().optional(),
      gallery: z
        .array(z.object({ src: image(), alt: z.string(), caption: z.string().optional() }))
        .default([]),
      /** Videos in public/, shown first in the gallery, in this order. Paths are relative to public/. `width`
          and `height` are the video's own pixel size, so the page can lay it out at its real shape before it
          loads. */
      videos: z
        .array(
          z.object({
            src: z.string(),
            width: z.number(),
            height: z.number(),
            poster: z.string().optional(),
            caption: z.string().optional(),
          }),
        )
        .default([]),
      /** A YouTube video, embedded first in the gallery. `id` is the part after watch?v= in its URL. */
      youtube: z.object({ id: z.string(), title: z.string(), caption: z.string().optional() }).optional(),
      facts: z.array(z.object({ label: z.string(), value: z.string() })).default([]),
      links: z.array(z.object({ label: z.string(), href: z.string().url() })).default([]),
      /** An interactive figure shown above the gallery: 'tether-walk' is src/components/TetherWalk.astro,
          'module-exploded' is ModuleExploded.astro, and 'braille-cams' is BrailleCams.astro. */
      interactive: z.enum(['tether-walk', 'module-exploded', 'braille-cams']).optional(),
      /** An animation that opens the page, above the title: 'cove-to-tether' is src/components/TetherIntro.astro. */
      intro: z.enum(['cove-to-tether']).optional(),
      /** One photo or video shown large, with a heading and a sentence beside it, between the interactive
          figure and the gallery. For what a page most wants seen, such as the finished hardware working. Give
          `src` and `alt` for a photo, or `video` (a path in public/, as in `videos`) for a video, which plays
          muted on a loop. */
      hero: z
        .object({
          src: image().optional(),
          alt: z.string().optional(),
          video: z
            .object({ src: z.string(), width: z.number(), height: z.number(), poster: z.string().optional() })
            .optional(),
          heading: z.string(),
          text: z.string(),
        })
        .refine((h) => (h.src && h.alt) || h.video, 'A hero needs a photo with alt text, or a video.')
        .optional(),
      /** A photo with numbered callouts and a matching parts list (src/components/CalloutFigure.astro), shown
          after the hero. Give it a photo with a transparent background (scripts/cutout.py). Each part's `x`
          and `y` are where its leader points, as % of the photo's width and height; `side` is which side of
          that point the number sits on; for up and down, `to` is how far its leader runs, as % of the height. */
      callouts: z
        .object({
          src: image(),
          alt: z.string(),
          heading: z.string(),
          text: z.string(),
          parts: z.array(
            z.object({
              x: z.number(),
              y: z.number(),
              side: z.enum(['left', 'right', 'up', 'down']).optional(),
              to: z.number().optional(),
              text: z.string(),
            }),
          ),
        })
        .optional(),
      /** Line drawings (names in src/assets/drawings/) shown faintly behind the project page. */
      sketches: z.array(z.string()).default([]),
    }),
});

export const collections = { projects };
