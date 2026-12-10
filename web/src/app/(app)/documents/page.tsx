import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function DocumentsPlaceholderPage() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Documents</CardTitle>
        <CardDescription>
          Authentication is active. Document upload and ingestion arrive in Milestone 2.
        </CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        Use Settings to review your account email or delete your account.
      </CardContent>
    </Card>
  );
}
