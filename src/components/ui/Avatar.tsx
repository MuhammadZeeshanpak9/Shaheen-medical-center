"use client";

import Image from "next/image";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { useReducedMotion } from "@/lib/useReducedMotion";

type AvatarProps = {
  initials: string;
  name: string;
  photo?: string;
  className?: string;
};

export default function Avatar({ initials, name, photo, className }: AvatarProps) {
  const reduced = useReducedMotion();

  return (
    <div style={{ perspective: 600 }}>
      <motion.div
        role="img"
        aria-label={name}
        style={{ transformStyle: "preserve-3d" }}
        whileHover={
          reduced ? undefined : { rotateX: -8, rotateY: 8, y: -2 }
        }
        transition={{ duration: 0.25, ease: "easeOut" }}
        className={cn(
          "flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-navy font-display text-lg font-semibold text-sky",
          photo && "relative",
          className,
        )}
      >
        {photo ? (
          <Image src={photo} alt={name} fill sizes="64px" className="object-cover" />
        ) : (
          initials
        )}
      </motion.div>
    </div>
  );
}
