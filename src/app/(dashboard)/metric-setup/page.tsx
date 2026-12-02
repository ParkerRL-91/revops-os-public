"use client";

import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ArrowRight, GitBranch, DollarSign } from "lucide-react";

// The Metric Setup wizard (retention/velocity/currency field mappings) was
// removed — Its mappings were written to org_metric_config but no
// calculation engine ever read them; retention and velocity metrics use
// fixed HubSpot deal properties, and currency/ARR conversion is handled by
// Field Mapping + Settings → General's ARR Config. See
//
export default function MetricSetupPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Metric Setup Has Moved</h1>
        <p className="text-sm text-foreground-secondary">
          This wizard has been retired. Use the two pages below to configure the
          HubSpot fields that RevOps OS calculations actually read.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent-light">
                <GitBranch className="h-5 w-5 text-accent" />
              </div>
              <div>
                <CardTitle>Field Mapping</CardTitle>
                <CardDescription>
                  Maps deal, line item, and company properties to the fields the
                  forecast and revenue engines compute from.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <Link href="/forecast/field-mapping">
              <Button className="gap-1.5">
                Open Field Mapping
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-success-muted">
                <DollarSign className="h-5 w-5 text-success" />
              </div>
              <div>
                <CardTitle>ARR &amp; Currency Config</CardTitle>
                <CardDescription>
                  Sets your home reporting currency and how ARR is derived from
                  deals — used across forecast, subscriptions, and reporting.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <Link href="/settings">
              <Button className="gap-1.5">
                Open Settings → General
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
