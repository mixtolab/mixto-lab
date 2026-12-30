"use client";

/**
 * The loading of the component: the only thing of this package that reaches the browser before it
 * is used.
 */
export const load = () => import("./component").then((module) => module.default);
