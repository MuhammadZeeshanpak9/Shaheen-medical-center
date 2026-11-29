"use client";

import { useState } from "react";
import Image from "next/image";
import { motion } from "framer-motion";
import Card from "@/components/ui/Card";
import Avatar from "@/components/ui/Avatar";
import type { TeamMember } from "@/lib/constants";
import { useReducedMotion } from "@/lib/useReducedMotion";

type PersonCardProps = {
  person: TeamMember;
  revealDelay?: number;
};

const BIO_PREVIEW_LENGTH = 140;

export default function PersonCard({ person, revealDelay = 0 }: PersonCardProps) {
  const reduced = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const y = reduced ? 0 : 8;
  const duration = reduced ? 0.01 : 0.35;
  const d = reduced ? () => 0 : (offset: number) => revealDelay + offset;

  const bioIsLong = person.bio.length > BIO_PREVIEW_LENGTH;
  const bioPreview = bioIsLong
    ? `${person.bio.slice(0, BIO_PREVIEW_LENGTH).trimEnd()}…`
    : person.bio;

  return (
    <Card revealDelay={revealDelay} className="flex flex-col items-start gap-0 overflow-hidden !p-0">
      <div className="relative aspect-[3/4] w-full bg-sky">
        {person.photo ? (
          <Image
            src={person.photo}
            alt={person.name}
            fill
            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
            className="object-cover object-top"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <Avatar initials={person.initials} name={person.name} className="h-20 w-20 text-2xl" />
          </div>
        )}
      </div>
      <div className="p-6">
        <motion.h3
          initial={{ opacity: 0, y }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration, ease: "easeOut", delay: d(0) }}
          className="font-display text-lg font-semibold text-navy"
        >
          {person.name}
        </motion.h3>
        <motion.p
          initial={{ opacity: 0, y }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration, ease: "easeOut", delay: d(0.06) }}
          className="mt-1 font-body text-sm font-semibold text-blue"
        >
          {person.role}
        </motion.p>
        {person.credentials && (
          <motion.p
            initial={{ opacity: 0, y }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: "-80px" }}
            transition={{ duration, ease: "easeOut", delay: d(0.1) }}
            className="mt-1 font-body text-sm text-ink-soft"
          >
            {person.credentials}
          </motion.p>
        )}
        <motion.p
          initial={{ opacity: 0, y }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration, ease: "easeOut", delay: d(0.14) }}
          className="mt-3 whitespace-pre-line font-body text-sm italic text-ink-soft"
        >
          {expanded ? person.bio : bioPreview}
        </motion.p>
        {bioIsLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-2 font-body text-sm font-semibold text-blue transition-colors hover:text-blue-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue"
          >
            {expanded ? "Show less" : "More info"}
          </button>
        )}
      </div>
    </Card>
  );
}
