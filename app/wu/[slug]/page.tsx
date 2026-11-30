import WalkUpClaim from "@/components/WalkUpClaim";

export default async function WalkUpPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <WalkUpClaim slug={slug} />;
}
