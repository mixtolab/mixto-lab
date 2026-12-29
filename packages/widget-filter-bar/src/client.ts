"use client";

/** The component's load: the only thing of this package that reaches the browser before using it. */
export const load = () => import("./component").then((module) => module.default);
