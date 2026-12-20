import {
  createContext,
  useContext,
  useEffect,
  useState,
  type PropsWithChildren,
} from 'react';
import { PomodoroController } from './pomodoro-store';

const PomodoroContext = createContext<PomodoroController | null>(null);
const PomodoroVersion = createContext(0);
export function PomodoroProvider({
  account,
  children,
}: PropsWithChildren<{ account?: string }>) {
  const [controller] = useState(() => new PomodoroController(account));
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const update = () => setVersion((v) => v + 1);
    controller.listeners.add(update);
    controller.start();
    return () => {
      controller.listeners.delete(update);
      controller.stop();
    };
  }, [controller]);
  return (
    <PomodoroContext.Provider value={controller}>
      <PomodoroVersion.Provider value={version}>
        {children}
      </PomodoroVersion.Provider>
    </PomodoroContext.Provider>
  );
}
export const usePomodoroController = () => useContext(PomodoroContext);
export function usePomodoro() {
  useContext(PomodoroVersion);
  return usePomodoroController();
}
