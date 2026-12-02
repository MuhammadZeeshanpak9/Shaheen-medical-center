import Image from "next/image";
import { cn } from "@/lib/utils";

type LogoProps = {
  className?: string;
};

export default function Logo({ className }: LogoProps) {
  return (
    <span
      className={cn(
        "relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white",
        className,
      )}
      aria-hidden="true"
    >
      <Image
        src="/images/logo-mark.png"
        alt=""
        fill
        sizes="40px"
        className="object-contain p-0.5"
      />
    </span>
  );
}
