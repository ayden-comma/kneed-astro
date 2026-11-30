// Coming-soon tiles: bakeries we have filmed but not released yet. Shown on the
// home page rail and the /bakeries grid after the published ones. They show the
// name and a still only: no episode number, no link, so the release order stays open.
//
// A bakery drops off this list by itself the moment it is published (matched on
// slug), so releasing an episode needs no code change. To add or remove one by
// hand, edit the list. Image URLs are the same Cloudinary stills the cards use.
// `blurb` is the bakery's listing description, copied from the admin on 2026-11-30
// (an unpublished bakery's row cannot be read by the public site, so it lives here).
export type ComingSoon = { slug: string; name: string; thumbnail: string; blurb: string };

export const COMING_SOON: ComingSoon[] = [
  { slug: 'wild-life-bakery', name: 'Wild Life Bakery', thumbnail: 'https://res.cloudinary.com/dwffvgcj1/image/upload/f_auto,q_auto,c_limit,w_960/v1788931535/kneed/wild-life-hero_esoh5m.jpg',
    blurb: 'In Brunswick East at 3am, head baker Neil works to the feel of the dough rather than the clock.' },
  { slug: 'back-alley-bakes', name: 'Back Alley Bakes', thumbnail: 'https://res.cloudinary.com/dwffvgcj1/image/upload/f_auto,q_auto,c_limit,w_960/v1788932912/kneed/back-alley-hero_kjkbk4.jpg',
    blurb: 'A tiny shopfront in industrial Coburg North, with viennoiserie in the window and meat pies out the back.' },
  { slug: 'cobb-lane',        name: 'Cobb Lane',        thumbnail: 'https://res.cloudinary.com/dwffvgcj1/image/upload/f_auto,q_auto,c_limit,w_960/v1788933387/kneed/cobb-lane-hero_rrrroo.jpg',
    blurb: 'A resting spot in the middle of the CBD, where the aroma pulls you in off the street. Prepped off-site, baked in-store. Ask about the Vollkornbrot.' },
];

/** The coming-soon bakeries that are not already published. */
export function comingSoonFor(publishedSlugs: string[]): ComingSoon[] {
  const live = new Set(publishedSlugs);
  return COMING_SOON.filter(b => !live.has(b.slug));
}
