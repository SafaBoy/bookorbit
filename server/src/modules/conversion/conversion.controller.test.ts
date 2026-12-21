import { Permission } from '@bookorbit/types';

import { PERMISSION_KEY } from '../../common/decorators/require-permission.decorator';
import { ConversionController } from './conversion.controller';

describe('ConversionController', () => {
  const user = { id: 7 } as never;

  function setup() {
    const service = {
      formats: vi.fn().mockResolvedValue({ options: [] }),
      convert: vi.fn().mockResolvedValue({ jobId: 1 }),
      status: vi.fn().mockResolvedValue({ id: 1, status: 'queued', targetFormat: 'pdf', error: null }),
      download: vi.fn().mockResolvedValue({ jobId: 2 }),
    };
    return { controller: new ConversionController(service as never), service };
  }

  it.each(['formats', 'convert', 'status', 'download'] as const)('requires the library download permission for %s', (method) => {
    expect(Reflect.getMetadata(PERMISSION_KEY, ConversionController.prototype[method])).toBe(Permission.LibraryDownload);
  });

  it('delegates every route with the parsed ids and current user', async () => {
    const { controller, service } = setup();
    const reply = {} as never;

    await controller.formats(9, user);
    await controller.convert(9, { targetFormat: 'pdf' }, user);
    await controller.status(9, 5, user);
    await controller.download(9, 'pdf', user, reply);

    expect(service.formats).toHaveBeenCalledWith(9, user);
    expect(service.convert).toHaveBeenCalledWith(9, 'pdf', user);
    expect(service.status).toHaveBeenCalledWith(9, 5, user);
    expect(service.download).toHaveBeenCalledWith(9, 'pdf', user, reply);
  });
});
