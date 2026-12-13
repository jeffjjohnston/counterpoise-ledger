import { createContext, useContext } from "react";

// Mount the live region inside the active dialog so it remains available
// to screen readers and the dialog's Tab loop.
export const ToastHostContext = createContext<React.RefCallback<HTMLDivElement> | null>(null);

export function ToastHost() {
  const register = useContext(ToastHostContext);
  return register ? <div ref={register} /> : null;
}
