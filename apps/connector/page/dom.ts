// Text from outside (model names, error codes) only ever becomes a text node or an attribute's value.
// Never use `innerHTML` on this page (SECURITY §12).

type Attributes = Readonly<Record<string, string | number | undefined>>;
export type Child = Node | string | null;

function fill<T extends Element>(element: T, attributes: Attributes, children: Child[]): T {
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined) element.setAttribute(name, String(value));
  }
  element.append(...children.filter((child) => child !== null));
  return element;
}

export const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] => fill(document.createElement(tag), attributes, children);

export const svg = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: Child[]
): SVGElementTagNameMap[K] =>
  fill(document.createElementNS("http://www.w3.org/2000/svg", tag), attributes, children);

/** Shows these children, and leaves the page alone when they are what it shows already. */
export function show(parent: Element, ...children: Child[]): void {
  const next = parent.cloneNode(false) as Element;
  next.append(...children.filter((child) => child !== null));
  if (!next.isEqualNode(parent)) parent.replaceChildren(...next.childNodes);
}
