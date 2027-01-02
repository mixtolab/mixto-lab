/**
 * The controls of the page that go on the line of a container's own bar (ADR 0421): the filters set
 * right over some tabs. The viewer lends them already drawn, and the container says where they go.
 */
import { createContext, type ReactNode, useContext } from "react";

const BesideControls = createContext<ReactNode>(null);

/** Only around the container itself: what it holds has its own bars. */
export const BesideControlsProvider = BesideControls.Provider;
export const useBesideControls = (): ReactNode => useContext(BesideControls);
