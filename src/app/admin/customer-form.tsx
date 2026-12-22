"use client";

import type { FunctionArgs } from "convex/server";
import { Input, Select } from "@/components/ds";
import type { api } from "../../../convex/_generated/api";

/**
 * The boxes for a new customer, shared by the Customers screen and the new
 * job form. Each hint says where the words end up, so the right details go in
 * the right box the first time.
 */

export type CustomerKind = "company" | "individual";

export const EMPTY_PERSON = { name: "", title: "", email: "", phone: "" };
export type PersonDraft = typeof EMPTY_PERSON;

export const EMPTY_CUSTOMER = {
  kind: "company" as CustomerKind,
  name: "",
  address: "",
  /** Who to talk to there. For an individual, their own email and phone. */
  person: EMPTY_PERSON,
};
export type CustomerDraft = typeof EMPTY_CUSTOMER;

/** Details typed for someone with no name have nowhere to be saved. */
export function personProblem(person: PersonDraft): string | null {
  const { name, ...rest } = person;
  const typed = Object.values(rest).some((value) => value.trim() !== "");
  return typed && name.trim() === ""
    ? "Add the contact's name, or clear their details."
    : null;
}

export function customerProblem(draft: CustomerDraft): string | null {
  if (draft.name.trim() === "") {
    return draft.kind === "company"
      ? "Add the company name."
      : "Add the person's name.";
  }
  return draft.kind === "company" ? personProblem(draft.person) : null;
}

export function customerArgs(
  draft: CustomerDraft,
): FunctionArgs<typeof api.customers.create>["customer"] {
  const { kind, name, address, person } = draft;
  if (kind === "individual") {
    return { kind, name, address, email: person.email, phone: person.phone };
  }
  return {
    kind,
    name,
    address,
    ...(person.name.trim() === "" ? {} : { contact: person }),
  };
}

export function KindSelect({
  value,
  onChange,
}: {
  value: CustomerKind;
  onChange: (kind: CustomerKind) => void;
}) {
  return (
    <Select
      label="Company or individual?"
      options={[
        { value: "company", label: "A company" },
        { value: "individual", label: "An individual" },
      ]}
      value={value}
      onChange={(next) => onChange(next as CustomerKind)}
    />
  );
}

export function CustomerFields({
  value,
  onChange,
}: {
  value: CustomerDraft;
  onChange: (draft: CustomerDraft) => void;
}) {
  const company = value.kind === "company";
  return (
    <>
      <div className="admin-fields">
        <Input
          label={company ? "Company name" : "Name"}
          hint="Prints at the top of their quotes, invoices and packing slips."
          value={value.name}
          onChange={(name) => onChange({ ...value, name })}
          required
        />
        <Input
          label={company ? "Company address" : "Address"}
          hint="Prints under the name."
          value={value.address}
          onChange={(address) => onChange({ ...value, address })}
        />
      </div>
      {company ? <h3 className="adm-subhead">Who you talk to there</h3> : null}
      <PersonFields
        named={company}
        value={value.person}
        onChange={(person) => onChange({ ...value, person })}
      />
    </>
  );
}

/** A contact at a company, or with `named` off, just how to reach someone
 * whose name is already in the form. */
export function PersonFields({
  named = true,
  value,
  onChange,
}: {
  named?: boolean;
  value: PersonDraft;
  onChange: (person: PersonDraft) => void;
}) {
  const set = (key: keyof PersonDraft) => (next: string) =>
    onChange({ ...value, [key]: next });
  return (
    <div className="admin-grid-2">
      {named ? (
        <>
          <Input
            label="Contact name"
            hint="A person, not a department. Prints as the contact."
            value={value.name}
            onChange={set("name")}
          />
          <Input
            label="Their position"
            hint="Like plant manager. For the shop only."
            value={value.title}
            onChange={set("title")}
          />
        </>
      ) : null}
      <Input
        label="Email"
        value={value.email}
        onChange={set("email")}
        inputMode="email"
      />
      <Input
        label="Phone"
        value={value.phone}
        onChange={set("phone")}
        inputMode="tel"
      />
    </div>
  );
}
