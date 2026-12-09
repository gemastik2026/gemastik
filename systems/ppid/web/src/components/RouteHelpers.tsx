import { Navigate, useParams } from "react-router-dom";

export function LegacyApplicationDetailRedirect() {
  const { id } = useParams();
  return <Navigate to={id ? `/admin/permohonan/${id}` : "/admin/permohonan/antrian"} replace />;
}
