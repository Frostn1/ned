export type Border = { left: number; top: number; right: number; bottom: number };

export type Monitor = { name: string; border: Border; width: number; height: number };

export type Side = "left" | "right" | "top" | "bottom";

export type Edge = { monitor: string; side: Side };

export type Link = { a: Edge; b: Edge };

export type Config = { enabled: boolean; links: Link[] };
