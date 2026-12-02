import WalkUpSelfClaimPage from "@/components/WalkUpSelfClaimPage";

export default async function WalkUpSelfClaimRoutePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <WalkUpSelfClaimPage token={token} />;
}
