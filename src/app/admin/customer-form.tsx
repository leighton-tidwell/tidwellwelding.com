"use client";

import type { FunctionArgs } from "convex/server";
import { Input, Select } from "@/components/ds";
import type { api } from "../../../convex/_generated/api";
import type { DateCheck } from "./date-field";
import { sameForm } from "./unsaved-changes";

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

/** Whether nothing has been filled in yet. */
export const isBlankCustomer = ({
  kind,
  name,
  address,
  person,
}: CustomerDraft) =>
  kind === EMPTY_CUSTOMER.kind &&
  sameForm({ name, address }, { name: "", address: "" }) &&
  sameForm(person, EMPTY_PERSON);

/** Details typed for someone with no name have nowhere to be saved. */
function personProblem(person: PersonDraft): string | null {
  const { name, ...rest } = person;
  const typed = Object.values(rest).some((value) => value.trim() !== "");
  return typed && name.trim() === ""
    ? "Add the contact's name, or clear their details."
    : null;
}

const nameBox = (id: string) => `${id}-name`;
const personId = (id: string) => `${id}-person`;

/** What stops a new customer from being saved, box by box, for the form's gate.
 * `id` is the one given to CustomerFields. */
export function customerChecks(id: string, draft: CustomerDraft): DateCheck[] {
  const company = draft.kind === "company";
  const unnamed = company ? "Add the company name." : "Add the person's name.";
  return [
    { id: nameBox(id), problem: draft.name.trim() === "" ? unnamed : null },
    {
      id: nameBox(personId(id)),
      problem: company ? personProblem(draft.person) : null,
    },
  ];
}

/** The same for PersonFields on its own, where the name is always needed. */
export function contactCheck(id: string, person: PersonDraft): DateCheck {
  return {
    id: nameBox(id),
    problem: person.name.trim() === "" ? "Add the contact's name." : null,
  };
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
  id,
  reveal,
  value,
  onChange,
}: {
  id: string;
  /** `attempt` from the form's gate: above 0, each box says what it needs. */
  reveal: number;
  value: CustomerDraft;
  onChange: (draft: CustomerDraft) => void;
}) {
  const company = value.kind === "company";
  const [name, person] = customerChecks(id, value);
  return (
    <>
      <div className="admin-fields">
        <Input
          id={name?.id}
          error={reveal > 0 ? (name?.problem ?? undefined) : undefined}
          label={company ? "Company name" : "Name"}
          hint="Prints at the top of their quotes, invoices and packing slips."
          value={value.name}
          onChange={(next) => onChange({ ...value, name: next })}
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
        id={personId(id)}
        named={company}
        nameRequired={person?.problem !== null}
        nameProblem={reveal > 0 ? person?.problem : null}
        value={value.person}
        onChange={(next) => onChange({ ...value, person: next })}
      />
    </>
  );
}

/** A contact at a company, or with `named` off, just how to reach someone
 * whose name is already in the form. */
export function PersonFields({
  id,
  named = true,
  nameRequired = true,
  nameProblem,
  describedBy,
  value,
  onChange,
}: {
  id: string;
  named?: boolean;
  nameRequired?: boolean;
  nameProblem?: string | null;
  /** The id of a note about a box, if there is one. */
  describedBy?: (box: keyof PersonDraft) => string | undefined;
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
            id={nameBox(id)}
            required={nameRequired}
            error={nameProblem ?? undefined}
            label="Contact name"
            hint="A person, not a department. Prints as the contact."
            value={value.name}
            onChange={set("name")}
            describedBy={describedBy?.("name")}
          />
          <Input
            label="Their position"
            hint="Like plant manager. For the shop only."
            value={value.title}
            onChange={set("title")}
            describedBy={describedBy?.("title")}
          />
        </>
      ) : null}
      <Input
        label="Email"
        value={value.email}
        onChange={set("email")}
        describedBy={describedBy?.("email")}
        inputMode="email"
      />
      <Input
        label="Phone"
        value={value.phone}
        onChange={set("phone")}
        describedBy={describedBy?.("phone")}
        inputMode="tel"
      />
    </div>
  );
}
