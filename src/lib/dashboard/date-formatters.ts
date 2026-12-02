export type DateGranularity = "year" | "quarter" | "month" | "week" | "day";

const MONTH_SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const MONTH_LONG = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const WEEKDAY_LONG = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const QUARTER_MONTH_RANGES: Record<number, string> = {
  0: "Jan–Mar",
  3: "Apr–Jun",
  6: "Jul–Sep",
  9: "Oct–Dec",
};

function parseIso(isoDate: string): Date {
  // Use noon UTC to avoid timezone boundary issues
  return new Date(isoDate.slice(0, 10) + "T12:00:00Z");
}

export function formatDateAxisLabel(
  isoDate: string,
  granularity: DateGranularity,
  previousIsoDate: string | null = null
): string {
  const d = parseIso(isoDate);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0-indexed
  const day = d.getUTCDate();

  switch (granularity) {
    case "year":
      return `${year}`;

    case "quarter": {
      const q = Math.floor(month / 3) + 1;
      return `Q${q} ${year}`;
    }

    case "month":
      return `${MONTH_SHORT[month]} ${year}`;

    case "week":
    case "day": {
      // For multi-year data: include year on first tick of each new year
      if (previousIsoDate) {
        const prev = parseIso(previousIsoDate);
        if (prev.getUTCFullYear() !== year) {
          return `${MONTH_SHORT[month]} ${day}, ${year}`;
        }
      }
      return `${MONTH_SHORT[month]} ${day}`;
    }

    default:
      return isoDate.slice(0, 10);
  }
}

export function formatDateTooltipLabel(isoDate: string, granularity: DateGranularity): string {
  const d = parseIso(isoDate);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0-indexed
  const day = d.getUTCDate();
  const weekday = d.getUTCDay(); // 0=Sunday

  switch (granularity) {
    case "year":
      return `${year}`;

    case "quarter": {
      const q = Math.floor(month / 3) + 1;
      const range = QUARTER_MONTH_RANGES[Math.floor(month / 3) * 3] ?? "";
      return `Q${q} ${year} (${range})`;
    }

    case "month":
      return `${MONTH_LONG[month]} ${year}`;

    case "week": {
      // Week bucket = Monday. End of week = Monday + 6 days = Sunday.
      const endDate = parseIso(isoDate);
      endDate.setUTCDate(day + 6);
      const endMonth = endDate.getUTCMonth();
      const endDay = endDate.getUTCDate();
      return `Week of ${MONTH_SHORT[month]} ${day}, ${year} (Mon–Sun ${MONTH_SHORT[endMonth]} ${endDay})`;
    }

    case "day":
      return `${WEEKDAY_LONG[weekday]}, ${MONTH_LONG[month]} ${day}, ${year}`;

    default:
      return isoDate.slice(0, 10);
  }
}

// Converts raw ISO date group strings from the DB into display labels
// (Replaces the old formatDateGroup function in dashboards/page.tsx)
export function formatDateGroup(raw: string, granularity: string): string {
  if (!raw || !/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw;
  return formatDateAxisLabel(raw, granularity as DateGranularity);
}
