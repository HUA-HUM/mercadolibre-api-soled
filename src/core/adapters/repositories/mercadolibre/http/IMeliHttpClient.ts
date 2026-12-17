import type { AxiosRequestConfig } from 'axios';
import type { MeliWriteOptions } from 'src/core/drivers/repositories/mercadolibre/http/MeliHttpClient';

export interface IMeliHttpClient {
  get<T>(path: string, config?: AxiosRequestConfig): Promise<T | null>;
  /** Throws MeliApiException on any ML error instead of returning null. */
  getStrict<T>(path: string, config?: AxiosRequestConfig): Promise<T>;
  post<T>(
    path: string,
    body: unknown,
    config?: AxiosRequestConfig,
    options?: MeliWriteOptions,
  ): Promise<T>;
  put<T>(
    path: string,
    body: unknown,
    config?: AxiosRequestConfig,
    options?: MeliWriteOptions,
  ): Promise<T>;
  delete<T>(path: string): Promise<T>;
}
