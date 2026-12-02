"use client";

/**
 * Create a product in the HubSpot product library. The form posts to
 * /api/quoting/products, the route the price book page, the Quoting setup guide and the guided
 * pricing modal all share. The product is HubSpot's; nothing is stored only in RevOps OS.
 */
import { useState } from "react";
import { signIn } from "next-auth/react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { BILLING_FREQUENCIES, BILLING_FREQUENCY_LABELS, validateNewProduct, type NewProductField } from "@/lib/quoting/product-form";
import type { CatalogProduct } from "@/lib/quoting/products";
import { CURRENCIES } from "./entry-fields";
import { QuotingApiError, errorText, quotingFetch } from "./api";
import { ErrorBox, Field, SavedNote, Select, TextArea } from "./ui";

interface Draft {
  name: string;
  sku: string;
  unitPrice: string;
  currency: string;
  billingFrequency: string;
  termMonths: string;
  description: string;
}

export interface CreatedProduct {
  product: CatalogProduct;
  currency: string;
}

function FieldError({ text }: { text?: string }) {
  return text ? <span className="block text-xs text-danger">{text}</span> : null;
}

export function NewProductForm({
  defaultCurrency,
  onCreated,
  onCancel,
  callbackUrl = "/settings#quoting-products",
}: {
  defaultCurrency: string;
  onCreated: (created: CreatedProduct) => void;
  onCancel?: () => void;
  callbackUrl?: string;
}) {
  const empty = (currency: string): Draft => ({
    name: "",
    sku: "",
    unitPrice: "",
    currency: CURRENCIES.includes(currency) ? currency : CURRENCIES[0],
    billingFrequency: "",
    termMonths: "",
    description: "",
  });
  const [draft, setDraft] = useState<Draft>(() => empty(defaultCurrency));
  const [created, setCreated] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<NewProductField, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [reconnect, setReconnect] = useState(false);
  const [saving, setSaving] = useState(false);
  const set = (key: keyof Draft) => (value: string) => setDraft((d) => ({ ...d, [key]: value }));

  const submit = async () => {
    setError(null);
    setReconnect(false);
    setCreated(null);
    const checked = validateNewProduct(draft);
    if (!checked.ok) {
      setFieldErrors(checked.fieldErrors);
      return;
    }
    setFieldErrors({});
    setSaving(true);
    try {
      const body = await quotingFetch<{ product: CatalogProduct }>("products", { method: "POST", body: draft });
      // Cleared so a second click cannot create the same product twice.
      setDraft(empty(draft.currency));
      setCreated(`${body.product.name} was created in the HubSpot product library.`);
      onCreated({ product: body.product, currency: checked.product.currency ?? draft.currency });
    } catch (err) {
      if (err instanceof QuotingApiError && err.fieldErrors) {
        setFieldErrors(Object.fromEntries(Object.entries(err.fieldErrors).map(([k, v]) => [k, Array.isArray(v) ? v.join(" ") : v])));
      }
      setReconnect(err instanceof QuotingApiError && err.code === "hubspot_reconnect_required");
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="space-y-3"
      data-testid="new-product-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="text-sm text-foreground-secondary">
        The product is created in your HubSpot product library, so it is also available in HubSpot. You can give it a price book entry once it is created.
      </p>
      <Field label="Name (required)">
        <Input data-testid="new-product-name" value={draft.name} onChange={(e) => set("name")(e.target.value)} maxLength={255} autoFocus />
        <FieldError text={fieldErrors.name} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Unit price (required)">
          <Input data-testid="new-product-price" inputMode="decimal" value={draft.unitPrice} onChange={(e) => set("unitPrice")(e.target.value)} placeholder="0.00" />
          <FieldError text={fieldErrors.unitPrice} />
        </Field>
        <Field label="Currency" hint="The price is saved in this currency where your portal has one.">
          <Select data-testid="new-product-currency" value={draft.currency} onChange={(e) => set("currency")(e.target.value)}>
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
          <FieldError text={fieldErrors.currency} />
        </Field>
        <Field label="SKU" hint="Optional; must not be used by another product.">
          <Input data-testid="new-product-sku" value={draft.sku} onChange={(e) => set("sku")(e.target.value)} maxLength={100} />
          <FieldError text={fieldErrors.sku} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Billing frequency" hint="Leave as one-time for a product that is not billed on a schedule.">
          <Select data-testid="new-product-frequency" value={draft.billingFrequency} onChange={(e) => set("billingFrequency")(e.target.value)}>
            <option value="">One-time</option>
            {BILLING_FREQUENCIES.map((f) => (
              <option key={f} value={f}>
                {BILLING_FREQUENCY_LABELS[f]}
              </option>
            ))}
          </Select>
          <FieldError text={fieldErrors.billingFrequency} />
        </Field>
        {draft.billingFrequency && (
          <Field label="Term in months" hint="Optional, for example 12 for a one-year subscription.">
            <Input data-testid="new-product-term" inputMode="numeric" value={draft.termMonths} onChange={(e) => set("termMonths")(e.target.value)} />
            <FieldError text={fieldErrors.termMonths} />
          </Field>
        )}
      </div>
      <Field label="Description">
        <TextArea data-testid="new-product-description" rows={2} value={draft.description} onChange={(e) => set("description")(e.target.value)} maxLength={2000} />
        <FieldError text={fieldErrors.description} />
      </Field>
      {created && <SavedNote testId="new-product-created">{created}</SavedNote>}
      {error && (
        <ErrorBox testId="new-product-error">
          {error}
          {reconnect && (
            <>
              {" "}
              <button type="button" className="underline" onClick={() => signIn("hubspot", { callbackUrl })}>
                Reconnect HubSpot
              </button>
            </>
          )}
        </ErrorBox>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          data-testid="new-product-save"
        >
          {saving ? "Creating in HubSpot…" : "Create the product"}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="rounded-md border border-border px-3 py-1.5 text-sm" data-testid="new-product-cancel">
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/** The form in a dialog, for the price book page's "New product" button and its empty state. */
export function NewProductDialog({
  open,
  defaultCurrency,
  onClose,
  onCreated,
}: {
  open: boolean;
  defaultCurrency: string;
  onClose: () => void;
  onCreated: (created: CreatedProduct) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="new-product-dialog">
        <DialogHeader>
          <DialogTitle>New product</DialogTitle>
          <DialogDescription>Create a product in the HubSpot product library. Products can also be added in HubSpot&apos;s own product library.</DialogDescription>
        </DialogHeader>
        <div className="overflow-y-auto px-5 py-4">
          {open && <NewProductForm defaultCurrency={defaultCurrency} onCreated={onCreated} onCancel={onClose} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}
