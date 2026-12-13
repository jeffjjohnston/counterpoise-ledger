import { LoginForm } from "./LoginForm";
import { usePageTitle } from "@/hooks/usePageTitle";

/**
 * A static page. The form asks the API in the browser whether registration is
 * open, because the flag and the user count both change after deploy.
 */
export default function LoginPage() {
  usePageTitle("Sign in");
  return <LoginForm />;
}
