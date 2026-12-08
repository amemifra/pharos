import FilmsPage from "../films-page";

/**
 * /films route — statically exported shell route rendering the films browse
 * component (app/(shell)/films-page.jsx). All data is fetched client-side.
 */
export const metadata = { title: "Films — Pharos" };

export default function Page() {
  return <FilmsPage />;
}
