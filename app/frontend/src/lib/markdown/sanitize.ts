import { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";

/**
 * GitHub-like sanitize schema, extended for our generated structure.
 * Raw HTML never reaches this point (remark-rehype drops it); this guards everything else.
 * Ids are not clobbered (footnote ids already carry the "user-content-" prefix; heading ids are added after sanitize).
 */
const base = defaultSchema;
type AttrList = NonNullable<NonNullable<SanitizeSchema["attributes"]>[string]>;
/** Base attributes for a tag, minus any value-restricted className rule, plus plain className and extras. */
const attrs = (tag: string, ...extra: AttrList) => [
  ...((base.attributes?.[tag] ?? []) as AttrList).filter((a) => !(Array.isArray(a) ? a[0] === "className" : a === "className")),
  "className",
  ...extra,
];

export const sanitizeSchema: SanitizeSchema = {
  ...base,
  clobber: [],
  tagNames: [...(base.tagNames ?? []), "details", "summary", "abbr", "dl", "dt", "dd", "mark"],
  attributes: {
    ...base.attributes,
    a: attrs("a", "title", ["dataAutoLabel", "1"]),
    div: attrs("div"),
    span: attrs("span", "ariaHidden", "dataIcon"),
    p: attrs("p"),
    ul: attrs("ul"),
    li: attrs("li"),
    details: attrs("details", "open"),
    summary: attrs("summary"),
    abbr: attrs("abbr", "title"),
    img: attrs("img", "alt", "title"),
    code: attrs("code"),
    section: attrs("section"),
    h2: attrs("h2"),
  },
  protocols: {
    ...base.protocols,
    href: [...(base.protocols?.href ?? []), "att", "wiki"],
    src: [...(base.protocols?.src ?? []), "att"],
  },
};
