import { describe, it, expect, vi, afterEach } from "vitest";
import {
  thisWeek,
  lastWeek,
  thisMonth,
  lastMonth,
  thisQuarter,
  lastQuarter,
  thisYear,
  lastYear,
  last7Days,
  last30Days,
  last90Days,
  thisFiscalYear,
  lastFiscalYear,
  thisFiscalQuarter,
  lastFiscalQuarter,
  today,
} from "./date-presets";

function setSystemDate(dateStr: string) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(dateStr + "T12:00:00Z"));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("date-presets", () => {
  describe("today", () => {
    it("returns today's date for both from and to", () => {
      setSystemDate("2026-06-15");
      const r = today();
      expect(r.from).toBe("2026-06-15");
      expect(r.to).toBe("2026-06-15");
    });
  });

  describe("thisWeek", () => {
    it("returns Sun-Sat range for a Wednesday", () => {
      setSystemDate("2026-06-17"); // Wednesday
      const r = thisWeek();
      expect(r.from).toBe("2026-06-14"); // Sunday
      expect(r.to).toBe("2026-06-20"); // Saturday
    });
  });

  describe("lastWeek", () => {
    it("returns previous Sunday-Saturday", () => {
      setSystemDate("2026-06-17"); // Wednesday
      const r = lastWeek();
      expect(r.from).toBe("2026-06-07"); // prev Sunday
      expect(r.to).toBe("2026-06-13"); // prev Saturday
    });
  });

  describe("thisMonth", () => {
    it("returns full current month", () => {
      setSystemDate("2026-06-15");
      const r = thisMonth();
      expect(r.from).toBe("2026-06-01");
      expect(r.to).toBe("2026-06-30");
    });
  });

  describe("lastMonth", () => {
    it("returns full previous month", () => {
      setSystemDate("2026-06-15");
      const r = lastMonth();
      expect(r.from).toBe("2026-05-01");
      expect(r.to).toBe("2026-05-31");
    });
  });

  describe("thisQuarter", () => {
    it("Q1 spans Jan 1 to Mar 31", () => {
      setSystemDate("2026-02-15");
      const r = thisQuarter();
      expect(r.from).toBe("2026-01-01");
      expect(r.to).toBe("2026-03-31");
    });

    it("Q2 spans Apr 1 to Jun 30", () => {
      setSystemDate("2026-06-15");
      const r = thisQuarter();
      expect(r.from).toBe("2026-04-01");
      expect(r.to).toBe("2026-06-30");
    });
  });

  describe("lastQuarter", () => {
    it("from Q2, returns Q1", () => {
      setSystemDate("2026-06-15");
      const r = lastQuarter();
      expect(r.from).toBe("2026-01-01");
      expect(r.to).toBe("2026-03-31");
    });

    it("from Q1, returns previous year Q4", () => {
      setSystemDate("2026-02-15");
      const r = lastQuarter();
      expect(r.from).toBe("2025-10-01");
      expect(r.to).toBe("2025-12-31");
    });
  });

  describe("thisYear", () => {
    it("returns full calendar year Jan 1 to Dec 31", () => {
      setSystemDate("2026-06-15");
      const r = thisYear();
      expect(r.from).toBe("2026-01-01");
      expect(r.to).toBe("2026-12-31");
    });
  });

  describe("lastYear", () => {
    it("returns full previous year", () => {
      setSystemDate("2026-06-15");
      const r = lastYear();
      expect(r.from).toBe("2025-01-01");
      expect(r.to).toBe("2025-12-31");
    });
  });

  describe("last7Days", () => {
    it("returns 7-day range", () => {
      setSystemDate("2026-06-15");
      const r = last7Days();
      expect(r.from).toBe("2026-06-08");
      expect(r.to).toBe("2026-06-15");
    });
  });

  describe("last30Days", () => {
    it("returns 30-day range", () => {
      setSystemDate("2026-06-15");
      const r = last30Days();
      expect(r.from).toBe("2026-05-16");
      expect(r.to).toBe("2026-06-15");
    });
  });

  describe("last90Days", () => {
    it("returns 90-day range", () => {
      setSystemDate("2026-06-15");
      const r = last90Days();
      expect(r.from).toBe("2026-03-17");
      expect(r.to).toBe("2026-06-15");
    });
  });

  describe("fiscal presets", () => {
    describe("thisFiscalYear (start = April)", () => {
      it("mid-FY: June returns full FY Apr 1 to Mar 31", () => {
        setSystemDate("2026-06-15");
        const r = thisFiscalYear(4);
        expect(r.from).toBe("2026-04-01");
        expect(r.to).toBe("2027-03-31");
      });

      it("before FY start: Feb returns prev FY Apr 1 to Mar 31", () => {
        setSystemDate("2026-02-15");
        const r = thisFiscalYear(4);
        expect(r.from).toBe("2025-04-01");
        expect(r.to).toBe("2026-03-31");
      });
    });

    describe("lastFiscalYear (start = April)", () => {
      it("mid-FY: June returns prev FY Apr-Mar", () => {
        setSystemDate("2026-06-15");
        const r = lastFiscalYear(4);
        expect(r.from).toBe("2025-04-01");
        expect(r.to).toBe("2026-03-31");
      });
    });

    describe("thisFiscalQuarter (start = April)", () => {
      it("June is FQ1 (Apr 1 to Jun 30)", () => {
        setSystemDate("2026-06-15");
        const r = thisFiscalQuarter(4);
        expect(r.from).toBe("2026-04-01");
        expect(r.to).toBe("2026-06-30");
      });

      it("August is FQ2 (Jul 1 to Sep 30)", () => {
        setSystemDate("2026-08-15");
        const r = thisFiscalQuarter(4);
        expect(r.from).toBe("2026-07-01");
        expect(r.to).toBe("2026-09-30");
      });
    });

    describe("lastFiscalQuarter (start = April)", () => {
      it("from FQ2 (Aug), returns FQ1 Apr-Jun", () => {
        setSystemDate("2026-08-15");
        const r = lastFiscalQuarter(4);
        expect(r.from).toBe("2026-04-01");
        expect(r.to).toBe("2026-06-30");
      });
    });

    describe("fiscal with Jan start (default)", () => {
      it("thisFiscalYear with start=1 equals thisYear", () => {
        setSystemDate("2026-06-15");
        const fy = thisFiscalYear(1);
        const cy = thisYear();
        expect(fy.from).toBe(cy.from);
        expect(fy.to).toBe(cy.to);
      });
    });
  });
});
