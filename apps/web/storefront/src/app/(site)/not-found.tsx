import { NotFoundContent } from "../../components/layout/not-found-content";

/** notFound() inside public pages: the (site) layout already provides the shell. */
export default function SiteNotFound() {
  return <NotFoundContent />;
}
