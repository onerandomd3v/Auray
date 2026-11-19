import { Skeleton } from "../../../../components/ui";

/** Streaming fallback shaped like the product page: gallery beside the narrow info column. */
export default function ProductLoading() {
  return (
    <div aria-busy="true" className="mx-auto grid max-w-page lg:grid-cols-12 lg:gap-12 lg:px-12">
      <span className="sr-only">Loading</span>
      <div className="lg:col-span-7">
        <Skeleton className="aspect-[3/4] w-full" />
      </div>
      <div className="px-5 pb-24 pt-10 sm:px-8 lg:col-span-5 lg:px-0 lg:pt-16">
        <div className="mx-auto flex max-w-narrow flex-col gap-8">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-8 w-3/4" />
          </div>
          <Skeleton className="h-3 w-20" />
          <div className="flex flex-col gap-3">
            <Skeleton className="h-3 w-12" />
            <div className="flex gap-2">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-11 w-14" />
              ))}
            </div>
          </div>
          <Skeleton className="h-12 w-full" />
        </div>
      </div>
    </div>
  );
}
