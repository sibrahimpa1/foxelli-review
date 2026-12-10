import { notFound } from "next/navigation";
import { Suspense } from "react";
import type { Metadata } from "next";
import { catalog, findEpisode, findSeries } from "@/lib/catalog";
import Workspace from "@/components/Workspace";

export function generateStaticParams() {
  return catalog.episodes.map((e) => ({ series: e.seriesSlug, episode: e.slug }));
}

export async function generateMetadata(props: PageProps<"/[series]/[episode]">): Promise<Metadata> {
  const { series, episode } = await props.params;
  const ep = findEpisode(series, episode);
  return { title: ep ? `${ep.series}, ${ep.episode}` : "Not found" };
}

export default async function EpisodePage(props: PageProps<"/[series]/[episode]">) {
  const { series, episode } = await props.params;
  const ep = findEpisode(series, episode);
  const s = findSeries(series);
  if (!ep || !s) notFound();
  return (
    <Suspense>
      <Workspace episode={ep} series={s} />
    </Suspense>
  );
}
