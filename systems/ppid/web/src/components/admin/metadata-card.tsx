import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

type MetadataCardProps = {
  title: string;
  description?: string | undefined;
  children: React.ReactNode;
  className?: string | undefined;
  contentClassName?: string | undefined;
};

export function MetadataCard({
  title,
  description,
  children,
  className,
  contentClassName,
}: MetadataCardProps) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className={cn(contentClassName)}>{children}</CardContent>
    </Card>
  );
}
