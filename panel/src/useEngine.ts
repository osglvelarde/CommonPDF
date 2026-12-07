import { useSyncExternalStore } from "react";
import type { Engine, EngineState } from "./engine";

export function useEngine(engine: Engine): EngineState {
  return useSyncExternalStore(engine.subscribe, engine.getState);
}
