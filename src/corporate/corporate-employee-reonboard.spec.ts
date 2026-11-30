import { CorporateEmployeesService } from './corporate-employees.service';
import type { Company } from './company.entity';
import type { CompanyEmployee } from './company-employee.entity';
import type { User } from '../users/user.entity';

describe('CorporateEmployeesService — reonboard e desvincular', () => {
  function buildAddEmployeeHarness(options: {
    existingEmployee?: CompanyEmployee | null;
    resolvedUser: User;
  }) {
    const company = { id: 'co-1', tradeName: 'ACME', legalName: 'ACME LTDA' } as Company;
    const savedEmployees: CompanyEmployee[] = [];
    const savedUsers: User[] = [];

    const employees = {
      findOne: jest.fn(async (opts: { where: { companyId: string; userId: string } }) => {
        if (!options.existingEmployee) return null;
        if (
          options.existingEmployee.companyId === opts.where.companyId &&
          options.existingEmployee.userId === opts.where.userId
        ) {
          return { ...options.existingEmployee, user: options.resolvedUser };
        }
        return null;
      }),
      create: jest.fn((payload: Partial<CompanyEmployee>) => payload),
      save: jest.fn(async (row: CompanyEmployee) => {
        savedEmployees.push(row);
        return { ...row, id: row.id ?? 'new-emp' };
      }),
    };

    const users = {
      findOne: jest.fn(),
      save: jest.fn(async (user: User) => {
        savedUsers.push(user);
        return user;
      }),
      create: jest.fn((payload: Partial<User>) => payload),
    };

    const service = Object.create(CorporateEmployeesService.prototype) as CorporateEmployeesService;
    (service as unknown as { employees: typeof employees }).employees = employees;
    (service as unknown as { users: typeof users }).users = users;

    jest
      .spyOn(service as unknown as { resolveEmployeeUser: () => Promise<User> }, 'resolveEmployeeUser')
      .mockResolvedValue(options.resolvedUser);

    jest.spyOn(service as unknown as { toDto: (row: CompanyEmployee) => unknown }, 'toDto').mockImplementation((row) => ({
      id: row.id,
      userId: row.userId,
      status: row.status,
    }));

    return { service, company, employees, savedEmployees, savedUsers };
  }

  it('reaproveita vínculo existente em vez de conflitar', async () => {
    const user = {
      id: 'user-1',
      name: 'Ana',
      email: 'ana@example.com',
      cpf: '12345678901',
      mobilePhone: '11999999999',
    } as User;

    const existing = {
      id: 'emp-1',
      companyId: 'co-1',
      userId: 'user-1',
      status: 'invited',
      invitedAt: new Date(),
      activatedAt: null,
    } as CompanyEmployee;

    const { service, company, employees, savedEmployees } = buildAddEmployeeHarness({
      existingEmployee: existing,
      resolvedUser: user,
    });

    await service.addEmployee(company, {
      name: 'Ana Silva',
      email: 'ana@example.com',
      mobilePhone: '11999999999',
    });

    expect(employees.save).toHaveBeenCalledTimes(1);
    expect(savedEmployees[0]?.status).toBe('invited');
    expect(savedEmployees[0]?.id).toBe('emp-1');
  });

  it('reativa vínculo inativo para pending no re-onboard', async () => {
    const user = {
      id: 'user-2',
      name: 'Bruno',
      email: 'bruno@example.com',
      cpf: null,
      mobilePhone: '11988887777',
    } as User;

    const existing = {
      id: 'emp-2',
      companyId: 'co-1',
      userId: 'user-2',
      status: 'inactive',
      invitedAt: new Date('2025-01-01'),
      activatedAt: new Date('2025-02-01'),
    } as CompanyEmployee;

    const { service, company, savedEmployees } = buildAddEmployeeHarness({
      existingEmployee: existing,
      resolvedUser: user,
    });

    await service.addEmployee(company, {
      name: 'Bruno',
      email: 'bruno@example.com',
      mobilePhone: '11988887777',
    });

    expect(savedEmployees[0]?.status).toBe('pending');
    expect(savedEmployees[0]?.invitedAt).toBeNull();
    expect(savedEmployees[0]?.activatedAt).toBeNull();
  });
});