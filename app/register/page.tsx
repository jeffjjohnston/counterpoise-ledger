import { RegisterForm } from "./RegisterForm";
import { usePageTitle } from "@/hooks/usePageTitle";

/**
 * A static page. The form asks the API in the browser whether registration is
 * open, and goes to /login when it is closed.
 */
export default function RegisterPage() {
  usePageTitle("Create account");
  return <RegisterForm />;
}
