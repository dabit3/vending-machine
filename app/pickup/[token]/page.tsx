import PickupPage from "@/components/PickupPage";

export default async function CodePickupPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <PickupPage token={token} />;
}
