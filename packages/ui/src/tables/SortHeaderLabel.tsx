/**
 * A column name that turns bold and accent colored while its column is sorted.
 * An unseen bold copy shares its grid cell, so the column is as wide sorted as
 * not. The copy is generated content, which keeps it out of the accessible
 * name, text search and the clipboard. The sorted state comes from the header
 * cell: `group/th` with `data-sorted`.
 */
export function SortHeaderLabel({ text }: { text: string }) {
  return (
    <span
      data-bold-label={text}
      className="grid after:invisible after:col-start-1 after:row-start-1 after:font-bold after:content-[attr(data-bold-label)]"
    >
      <span className="col-start-1 row-start-1 group-data-[sorted]/th:font-bold group-data-[sorted]/th:text-accent-text">
        {text}
      </span>
    </span>
  );
}
