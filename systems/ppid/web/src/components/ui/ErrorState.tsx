/**
 * File: frontend/my-app/src/components/ui/ErrorState.tsx
 * Deskripsi: Komponen UI untuk menampilkan status error.
 */
import React from "react"
import { AlertCircle, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"

interface ErrorStateProps {
    title?: string
    message?: string
    onRetry?: () => void
}

const ErrorState: React.FC<ErrorStateProps> = ({
    title = "Terjadi Kesalahan",
    message = "Gagal memuat data. Silakan coba lagi.",
    onRetry,
}) => {
    return (
        <div className="flex flex-col items-center justify-center py-12 text-center text-muted-foreground">
            <AlertCircle className="mb-4 size-12 text-destructive" />
            <h3 className="mb-2 text-xl font-semibold text-foreground">{title}</h3>
            <p className="mx-auto mb-6 max-w-md text-sm">{message}</p>
            {onRetry && (
                <Button onClick={onRetry} variant="outline" className="gap-2">
                    <RefreshCw data-icon="inline-start" />
                    Coba Lagi
                </Button>
            )}
        </div>
    )
}

export default ErrorState
