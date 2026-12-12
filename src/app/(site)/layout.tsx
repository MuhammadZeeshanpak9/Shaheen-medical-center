import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import AmbientLayer from "@/components/motion/AmbientLayer";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AmbientLayer />
      <Navbar />
      {children}
      <Footer />
    </>
  );
}
