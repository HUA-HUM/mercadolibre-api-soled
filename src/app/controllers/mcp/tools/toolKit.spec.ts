import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import {
  ToolInputError,
  describeMeliError,
  normalizeItemId,
  runTool,
} from './toolKit';

describe('toolKit', () => {
  it('explains ML permission blocks instead of a raw 403', () => {
    const error = MeliApiException.fromMeliError(
      403,
      'PA_UNAUTHORIZED_RESULT_FROM_POLICIES',
      'At least one policy returned UNAUTHORIZED.',
    );

    expect(describeMeliError(error)).toContain('habilitar ese permiso');
  });

  it('passes on ML error causes but not its warnings', () => {
    const error = MeliApiException.fromMeliError(
      400,
      'x',
      'Cannot update item',
      [
        { code: 'a', type: 'error', message: 'el título es muy largo' },
        { code: 'b', type: 'warning', message: 'ignorar' },
      ],
    );

    const text = describeMeliError(error);
    expect(text).toContain('el título es muy largo');
    expect(text).not.toContain('ignorar');
  });

  it('turns errors into tool errors, hiding unexpected ones', async () => {
    const known = await runTool('t', () =>
      Promise.reject(new ToolInputError('falta algo')),
    );
    const unknown = await runTool('t', () =>
      Promise.reject(new Error('secreto interno')),
    );

    expect(known).toMatchObject({
      isError: true,
      content: [{ text: 'falta algo' }],
    });
    expect(JSON.stringify(unknown)).not.toContain('secreto interno');
  });

  it('normalizes item ids and rejects anything else', () => {
    expect(normalizeItemId(' mla-123 ')).toBe('MLA123');
    expect(() => normalizeItemId('123')).toThrow(ToolInputError);
  });
});
