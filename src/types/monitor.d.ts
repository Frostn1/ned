export type Border = { left: number; top: number; right: number; bottom: number };

export type Monitor = { id: string; name: string; model: string; scale: number; primary: boolean; border: Border; width: number; height: number };

export type Side = "left" | "right" | "top" | "bottom";

/** One end of a portal: the part of an edge from `start` to `end`, as fractions along it. */
export type Edge = { monitor: string; side: Side; start: number; end: number };

export type Link = { a: Edge; b: Edge };

export type Config = { enabled: boolean; links: Link[] };
