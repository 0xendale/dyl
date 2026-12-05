"use client";

import dynamic from "next/dynamic";
import { Loading } from "../../language-settings";
import { LocalFilms } from "./local-films";

// Real films from a local film workspace, through the film companion on this computer. Browser-only: the connection
// lives in this page's memory.
const Films = dynamic(() => Promise.resolve(LocalFilms), {
  ssr: false,
  loading: () => <Loading en="Opening local films…" vi="Đang mở phim trên máy…" />,
});

export default function LocalFilmsPage() {
  return <Films />;
}
