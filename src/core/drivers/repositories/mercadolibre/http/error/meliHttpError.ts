import axios from 'axios';
import { redactSecrets } from './MeliApiException';

export class MeliHttpErrorHandler {
  static handle(error: unknown): null {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;

      // 🟡 Errores esperables (NO rompen flujo)
      if (
        status === 400 || // parámetros inválidos (ML es muy estricto)
        status === 403 || // métricas no disponibles / permisos
        status === 404 // recurso inexistente
      ) {
        const data = error.response?.data as { message?: string } | undefined;
        console.warn(
          `[MELI API] ${status} – ${redactSecrets(data?.message ?? 'No data')}`,
        );
        return null;
      }

      // 🔴 Errores reales
      throw new Error(
        `[MELI API ERROR] ${status ?? 'UNKNOWN'} – ${redactSecrets(error.message)}`,
      );
    }

    // 🔴 Error no Axios
    throw error;
  }
}
