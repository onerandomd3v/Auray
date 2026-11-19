import { Skeleton } from "../../components/ui";

/** Streaming fallback that mirrors the page-title-plus-grid layout. */
export default function Loading() {
  return (
    <div aria-busy="true" className="mx-auto max-w-page px-5 pb-32 sm:px-8 lg:px-12">
      <span className="sr-only">Loading</span>
      <div className="flex flex-col items-center gap-4 pb-14 pt-16 sm:pt-24">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-3 w-20" />
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-12 pt-10 md:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex flex-col gap-4">
            <Skeleton className="aspect-[3/4]" />
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        ))}
      </div>
    </div>
  );
}
