import { Request, Response } from 'express';

import {
  createNewCompany,
  generateCustomId,
  generateSubscriptionCustomId,
  handleCreateBrand,
} from '@services/companyService';
import { logAdminChange } from '@services/campaignServices';
import { Company, CompanyType, CustomPackage, Package } from '@prisma/client';
import { uploadCompanyLogo } from '@configs/cloudStorage.config';
import { ClientInvitation } from '@configs/nodemailer.config';
import jwt, { Secret } from 'jsonwebtoken';
import dayjs from 'dayjs';

import { getIo } from '../config/socket';
import { prisma } from '@/src/prisma/prisma';

// for creating new company with brand
export const createCompany = async (req: Request, res: Response) => {
  const data = JSON.parse(req.body.data);
  const adminId = req.userId;

  const companyLogo = (req.files as { companyLogo: object })?.companyLogo as { tempFilePath: string; name: string };
  let publicURL: string | null = '';
  try {
    if (companyLogo) {
      publicURL = await uploadCompanyLogo(companyLogo.tempFilePath, companyLogo.name);
    }

    const company = await createNewCompany(data, publicURL);

    const adminLogMessage = `Created A New company ${company.name} `;
    logAdminChange(adminLogMessage, adminId, req);
    return res.status(201).json({ company, message: 'A new company has been created' });
  } catch (error: any) {
    console.log('Error creating company:', error);
    if (error.message.includes('Company already exists')) {
      return res.status(400).json({ message: 'Company already exists' });
    }
    return res.status(400).json({
      message: error.message || 'An unexpected error occurred while creating the company.',
    });
  }
};

export const getAllCompanies = async (_req: Request, res: Response) => {
  try {
    const companies = await prisma.company.findMany({
      where: {
        isArchived: false,
      },
      include: {
        brand: {
          include: {
            campaign: true,
          },
        },
        pic: true,
        subscriptions: {
          include: {
            package: true,
            customPackage: true,
            campaign: {
              select: {
                id: true,
                creditsUtilized: true,
              },
            },
          },
        },
        campaign: true,
        clients: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                email: true,
                role: true,
                status: true,
              },
            },
          },
        },
      },
    });

    const companiesWithSummary = companies.map((company) => {
      const activeSubscriptions = company.subscriptions.filter((sub) => sub.status === 'ACTIVE');
      const totalCredits = activeSubscriptions.reduce((sum, sub) => sum + (sub.totalCredits || 0), 0);

      const usedCredits = activeSubscriptions.reduce((sum, sub) => sum + (sub.creditsUsed || 0), 0);

      const creditSummary = {
        totalCredits,
        usedCredits,
        remainingCredits: totalCredits - usedCredits,
        activePackagesCount: activeSubscriptions.length,
        nextExpiryDate:
          activeSubscriptions.length > 0
            ? activeSubscriptions.sort((a, b) => new Date(a.expiredAt).getTime() - new Date(b.expiredAt).getTime())[0]
                .expiredAt
            : null,
      };
      return { ...company, creditSummary };
    });
    return res.status(200).json(companiesWithSummary);
  } catch (err) {
    return res.status(400).json({ message: err });
  }
};

// Creators who have been sent an agreement for the campaign
const sentAgreementSelect = {
  where: { isSent: true },
  select: { userId: true },
} as const;

export const getCompanyById = async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const company = await prisma.company.findUnique({
      where: {
        id: id,
      },
      include: {
        brand: {
          include: {
            campaign: {
              include: {
                campaignBrief: {
                  select: {
                    industries: true,
                    startDate: true,
                    images: true,
                  },
                },
                creatorAgreement: sentAgreementSelect,
              },
            },
          },
        },
        pic: true,
        subscriptions: {
          include: {
            package: true,
            customPackage: true,
            campaign: true,
          },
        },
        campaign: {
          include: {
            subscription: {
              select: {
                currency: true,
              },
            },
            campaignBrief: {
              select: {
                industries: true,
                startDate: true,
                images: true,
              },
            },
            creatorAgreement: sentAgreementSelect,
          },
        },
        clients: true,
      },
    });

    if (!company) return res.status(404).json({ message: 'Company not found' });

    // Replace the agreement rows with a count: one creator can have several sent agreements
    // (agreement rounds), so count distinct creators.
    const withSentCreatorCount = <T extends { creatorAgreement: { userId: string }[] }>({
      creatorAgreement,
      ...campaign
    }: T) => ({
      ...campaign,
      sentCreatorCount: new Set(creatorAgreement.map((agreement) => agreement.userId)).size,
    });

    const activeSubscriptions = company.subscriptions.filter((sub) => sub.status === 'ACTIVE');

    const packagesWithRemainingCredits = activeSubscriptions.filter((sub) => (sub.totalCredits || 0) > sub.creditsUsed);
    packagesWithRemainingCredits.sort((a, b) => new Date(a.expiredAt).getTime() - new Date(b.expiredAt).getTime());
    const validityTrackingPackage = packagesWithRemainingCredits[0] || null;

    const totalCredits = activeSubscriptions.reduce((sum, sub) => sum + (sub.totalCredits || 0), 0);
    const usedCredits = activeSubscriptions.reduce((sum, sub) => sum + (sub.creditsUsed || 0), 0);

    const sanitizedSubs = [];

    for (const subs of company.subscriptions) {
      const campaigns = subs.campaign;

      const totalCreditsUtilized = campaigns.reduce((acc, cur) => acc + (cur.creditsUtilized ?? 0), 0);

      const data = {
        ...subs,
        creditsUtilized: totalCreditsUtilized,
        creditsUsed: subs.creditsUsed || 0,
      };

      sanitizedSubs.push(data);
    }

    const creditsUtilized = activeSubscriptions.reduce((acc, subs) => {
      const campaigns = subs.campaign;

      const totalCreditsUtilized = campaigns.reduce((acc, cur) => acc + (cur.creditsUtilized ?? 0), 0);

      return acc + totalCreditsUtilized;
    }, 0);

    const creditSummary = {
      totalCredits,
      usedCredits,
      remainingCredits: totalCredits - usedCredits,
      validityPackageExpiry: validityTrackingPackage ? validityTrackingPackage.expiredAt : null,
      activePackagesCount: activeSubscriptions.length,
      nextExpiryDate:
        activeSubscriptions.length > 0
          ? activeSubscriptions.sort((a, b) => new Date(a.expiredAt).getTime() - new Date(b.expiredAt).getTime())[0]
              .expiredAt
          : null,
    };

    return res.status(200).json({
      ...company,
      brand: company.brand.map((brand) => ({
        ...brand,
        campaign: brand.campaign.map(withSentCreatorCount),
      })),
      campaign: company.campaign.map(withSentCreatorCount),
      subscriptions: sanitizedSubs,
      creditSummary,
    });
  } catch (err) {
    // console.log(err);
    return res.status(400).json({ message: err });
  }
};

export const createBrand = async (req: Request, res: Response) => {
  const adminId = req.userId;

  try {
    const brand = await handleCreateBrand(req.body);
    const adminLogMessage = `Created A New Brand ${brand.name} `;
    logAdminChange(adminLogMessage, adminId, req);
    return res.status(200).json({ brand, message: 'Brand is successfully created!' });
  } catch (err) {
    return res.status(400).json({ message: err?.message });
  }
};

export const getAllBrands = async (req: Request, res: Response) => {
  try {
    const brands = await prisma.brand.findMany();
    return res.status(200).json(brands);
  } catch (err) {
    return res.status(400).json({ message: err });
  }
};

export const createOneCompany = async (req: Request, res: Response) => {
  const { name, email, phone, website } = req.body;
  try {
    const company = await prisma.company.create({
      data: {
        name,
        email,
        phone,
        website,
      },
    });
    return res.status(201).json({ company });
  } catch (err) {
    return res.status(400).json({ message: err });
  }
};

export const createOneBrand = async (req: Request, res: Response) => {
  const {
    name,
    email,
    phone,
    client,
    brandInstagram,
    brandTiktok,
    brandFacebook,
    brandIndustries,
  }: {
    name: string;
    email: string;
    phone: string;
    brandInstagram: string;
    brandTiktok: string;
    brandFacebook: string;
    client: Company;
    brandIndustries: string[];
  } = req.body;
  try {
    const existingClient = await prisma.company.findUnique({
      where: {
        id: client.id,
      },
    });

    if (!existingClient) {
      return res.status(404).json({ message: 'Client not found.' });
    }

    const brand = await prisma.brand.create({
      data: {
        name: name,
        email: email,
        phone: phone,
        companyId: existingClient.id,
        instagram: brandInstagram,
        facebook: brandFacebook,
        tiktok: brandTiktok,
        industries: brandIndustries,
      },
    });

    return res.status(200).json({ brand, message: 'Brand created successfully.' });
  } catch (err) {
    return res.status(400).json({ message: err });
  }
};

export const deleteCompany = async (req: Request, res: Response) => {
  const { id } = req.params;
  const adminId = req.userId;

  try {
    const company = await prisma.company.findUnique({
      where: {
        id: id,
      },
      include: {
        brand: true,
      },
    });

    if (company && company.brand.length < 1) {
      await prisma.company.delete({
        where: {
          id: id,
        },
      });
      const adminLogMessage = `Removed Company - ${company.name} `;
      logAdminChange(adminLogMessage, adminId, req);
      return res.status(200).json({ message: 'Sucessfully remove company 2' });
    }

    if (company) {
      for (const item of company.brand) {
        await prisma.brand.delete({
          where: {
            id: item.id,
          },
        });
      }
      await prisma.company.delete({
        where: {
          id: id,
        },
      });
      const adminLogMessage = `Removed Company - ${company.name} `;
      logAdminChange(adminLogMessage, adminId, req);
      return res.status(200).json({ message: 'Sucessfully remove company' });
    }
  } catch (error) {
    return res.status(400).json(error);
  }
};

export const archiveCompanies = async (req: Request, res: Response) => {
  const { ids } = req.body as { ids: string[] };
  const adminId = req.userId;

  if (!Array.isArray(ids) || ids.length < 1) {
    return res.status(400).json({ message: 'No company ids provided' });
  }

  try {
    const companies = await prisma.company.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });

    await prisma.$transaction([
      prisma.company.updateMany({
        where: { id: { in: ids } },
        data: { isArchived: true, archivedAt: new Date() },
      }),
      prisma.client.updateMany({
        where: { companyId: { in: ids } },
        data: { isActive: false },
      }),
    ]);

    const adminLogMessage = `Deleted ${companies.length} company(ies) - ${companies.map((c) => c.name).join(', ')}`;
    logAdminChange(adminLogMessage, adminId, req);

    return res.status(200).json({ message: 'Successfully deleted company(ies)' });
  } catch (error) {
    return res.status(400).json(error);
  }
};

export const editCompany = async (req: Request, res: Response) => {
  const {
    companyId,
    companyName,
    companyEmail,
    companyPhone,
    companyAddress,
    companyWebsite,
    companyAbout,
    companyObjectives,
    companyRegistrationNumber,
    type,
  } = JSON.parse(req.body.data);
  const adminId = req.userId;

  if (type && !Object.values(CompanyType).includes(type)) {
    return res.status(400).json({ message: 'Invalid client type' });
  }

  try {
    let logoURL = '';

    if (req.files && req.files.companyLogo) {
      const logo = (req.files as any).companyLogo;
      logoURL = await uploadCompanyLogo(logo.tempFilePath, logo.name);
    }

    const updateCompanyData = {
      name: companyName,
      about: companyAbout,
      objectives: companyObjectives,
      email: companyEmail,
      phone: companyPhone,
      address: companyAddress,
      website: companyWebsite,
      registration_number: companyRegistrationNumber,
      ...(logoURL && { logo: logoURL }),
      ...(type && { type: type as CompanyType }),
    };

    const updatedCompany = await prisma.company.update({
      where: {
        id: companyId,
      },
      data: updateCompanyData,
    });

    const adminLogMessage = `Updated Company - ${updatedCompany.name} `;
    logAdminChange(adminLogMessage, adminId, req);

    return res.status(200).json({ message: 'Succesfully updated', ...updatedCompany });
  } catch (error) {
    return res.status(400).json(error);
  }
};

export const getBrand = async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const brand = await prisma.brand.findUnique({
      where: {
        id: id,
      },
      include: {
        company: true,
      },
    });
    return res.status(200).json(brand);
  } catch (error) {
    return res.status(400).json(error);
  }
};

export const editBrand = async (req: Request, res: Response) => {
  const {
    brandId,
    brandName,
    brandEmail,
    brandPhone,
    brandInstagram,
    brandTiktok,
    brandWebsite,
    brandAbout,
    brandObjectives,
    brandIndustries,
  } = req.body;

  try {
    const updatedCompany = await prisma.brand.update({
      where: {
        id: brandId,
      },
      data: {
        name: brandName,
        description: brandAbout,
        objectives: brandObjectives,
        email: brandEmail,
        phone: brandPhone,
        instagram: brandInstagram,
        tiktok: brandTiktok,
        website: brandWebsite,
        industries: brandIndustries,
      },
    });

    return res.status(200).json({ message: 'Succesfully updated', ...updatedCompany });
  } catch (error) {
    return res.status(400).json(error);
  }
};

export const getOptions = async (_req: Request, res: Response) => {
  try {
    const company = await prisma.company.findMany({
      select: {
        id: true,
        name: true,
        logo: true,
      },
    });

    const brand = await prisma.brand.findMany({
      select: {
        id: true,
        name: true,
      },
    });

    return res.status(200).json([...company, ...brand]);
  } catch (error) {
    return res.status(400).json(error);
  }
};

export const getBrandsByClientId = async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const brands = await prisma.brand.findMany({
      where: {
        companyId: id,
      },
    });

    return res.status(200).json(brands);
  } catch (error) {
    return res.status(400).json(error);
  }
};

const PACKAGE_HIERARCHY: Record<string, number> = {
  Trial: 0,
  Basic: 1,
  Essential: 2,
  Pro: 3,
  Ultra: 4,
  Custom: 99,
};

export const handleLinkNewPackage = async (req: Request, res: Response) => {
  const { companyId } = req.params;
  const data = req.body;
  const { invoiceDate, validityPeriod, currency, packageId, packageType, totalUGCCredits, packageValue, campaignId } =
    data;
  const adminId = req.userId;

  if (!companyId) return res.status(404).json({ message: 'Company ID not found.' });

  try {
    await prisma.$transaction(async (tx) => {
      let type;
      const company = await tx.company.findUnique({
        where: { id: companyId },
        include: { brand: true, subscriptions: { include: { customPackage: true, package: true } } },
      });

      if (!company) throw new Error('Company not found');

      if (!company.type && company.brand.length) {
        type = await tx.company.update({ where: { id: company.id }, data: { type: 'agency' } });
      } else {
        type = await tx.company.update({ where: { id: company.id }, data: { type: 'directClient' } });
      }

      if (!company.clientId) {
        const id = await generateCustomId(type.type);
        await tx.company.update({ where: { id: company.id }, data: { clientId: id } });
      }

      const id: string = await generateSubscriptionCustomId();
      const expiredAt = dayjs(invoiceDate).add(parseInt(validityPeriod), 'months').format();

      // const subscription = company.subscriptions.find((sub) => sub.status === 'ACTIVE');
      // const creditsUsed = (subscription?.totalCredits ?? 0) - (subscription?.creditsUsed ?? 0);
      // const isExpired = dayjs(subscription?.expiredAt).isBefore(dayjs(), 'date');

      // if (subscription && creditsUsed > 0 && !isExpired) {
      //   throw new Error('Package is still active. Please deactivate or complete the package before proceeding.');
      // }

      const subscriptionData = {
        creditsUsed: 0,
        expiredAt,
        subscriptionId: id,
        currency: currency,
      };

      let customPackage: CustomPackage | null = null;
      let fixedPackage: Package | null = null;
      const newPrice = parseFloat(packageValue);
      let newPackageName = '';

      // Parallelize independent operations
      if (packageType === 'Custom') {
        customPackage = await tx.customPackage.create({
          data: {
            customName: packageType,
            customCredits: parseInt(totalUGCCredits),
            customPrice: parseFloat(packageValue),
            customValidityPeriod: parseInt(validityPeriod),
          },
        });
        newPackageName = 'Custom';
      }

      if (packageId) {
        fixedPackage = await tx.package.findUnique({
          where: { id: packageId },
        });
        newPackageName = fixedPackage?.name || 'Unknown';
      }

      if (packageType !== 'Custom' && !fixedPackage) {
        throw new Error('Fixed package not found');
      }

      const sortedSubscriptions = [...company.subscriptions].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );
      const previousSubscription = sortedSubscriptions[0];

      let changeType: 'NEW_PACKAGE' | 'RENEWAL' | 'UPGRADE' | 'DOWNGRADE' = 'NEW_PACKAGE';
      let previousPackageId = null;

      if (previousSubscription) {
        previousPackageId = previousSubscription.packageId || previousSubscription.customPackageId;

        let oldPackageName = '';
        if (previousSubscription.package) {
          oldPackageName = previousSubscription.package.name || '';
        } else if (previousSubscription.customPackage) {
          oldPackageName = 'Custom';
        }

        const oldRank = PACKAGE_HIERARCHY[oldPackageName] ?? -1;
        const newRank = PACKAGE_HIERARCHY[newPackageName] ?? -1;

        if (newRank > oldRank) {
          changeType = 'UPGRADE';
        } else if (newRank < oldRank) {
          changeType = 'DOWNGRADE';
        } else {
          changeType = 'RENEWAL';
        }
      }

      const subscriptionsExpiring = company.subscriptions.filter(
        (sub) => sub.status === 'ACTIVE' && dayjs(sub.expiredAt).isBefore(dayjs(), 'date'),
      );

      for (const sub of subscriptionsExpiring) {
        await tx.subscription.update({
          where: {
            id: sub.id,
          },
          data: {
            status: 'EXPIRED',
          },
        });
      }

      const newSubscription = await tx.subscription.create({
        data: {
          companyId: company.id,
          ...(packageType === 'Custom'
            ? {
                customPackageId: customPackage!.id,
                totalCredits: customPackage?.customCredits,
                packagePrice: customPackage?.customPrice,
              }
            : {
                packageId: fixedPackage!.id,
                totalCredits: fixedPackage?.credits,
                packagePrice: parseFloat(packageValue),
              }),
          ...subscriptionData,
        },
      });

      await tx.subscriptionHistory.create({
        data: {
          companyId: company.id,
          subscriptionId: newSubscription.id,
          changeType: changeType,
          previousPackageId: previousPackageId,
          newPackageId: packageType === 'Custom' ? customPackage!.id : fixedPackage!.id,
          amountPaid: newPrice,
          currency: currency || 'MYR',
          actionByUserId: adminId,
        },
      });
    });

    // If this was attached from a specific campaign's modal, push the change to anyone with
    // that campaign open right now (e.g. "Package Credits Remaining") so it updates without a
    // manual refresh.
    if (campaignId) {
      getIo().to(campaignId).emit('campaign:credits:updated', { campaignId });
    }

    return res.status(200).json({ message: 'Successfully created' });
  } catch (error) {
    return res.status(400).json(error?.message);
  }
};

export const getUniqueClientId = async (req: Request, res: Response) => {
  const { type } = req.query;
  try {
    const id = await generateCustomId(type);
    console.log(id);

    return res.status(200).json(id);
  } catch (error) {
    return res.status(400).json(error);
  }
};

export const clientOverview = async (req: Request, res: Response) => {
  try {
    const clients = await prisma.company.count();
    return res.status(200).json(clients);
  } catch (error) {
    return res.status(400).json(error);
  }
};

export const activateClient = async (req: Request, res: Response) => {
  const { companyId } = req.params;
  const adminId = req.userId;

  try {
    // Get company information
    const company = await prisma.company.findUnique({
      where: { id: companyId },
      include: {
        pic: true, // Get person in charge details
        clients: true,
      },
    });

    if (!company) {
      return res.status(404).json({ message: 'Company not found' });
    }

    if (!company.pic[0].email) {
      return res.status(400).json({ message: 'PIC email not found' });
    }

    // Check if client user already exists
    const existingUser = await prisma.user.findFirst({
      where: { email: company.pic[0].email.toLowerCase() },
    });

    if (existingUser && !company.clients.find((a) => a.userId !== existingUser.id)) {
      const existingClient = await prisma.client.findFirst({
        where: {
          userId: existingUser.id,
        },
      });

      if (existingClient) {
        await prisma.client.update({
          where: {
            id: existingClient.id,
          },
          data: {
            companyId: companyId,
          },
        });
      } else {
        await prisma.client.create({
          data: {
            companyId: companyId,
            userId: existingUser.id,
          },
        });
      }

      return res.status(200).json({ message: 'Client account is activated!' });
    }

    // if (existingUser) {
    //   return res.status(400).json({ message: 'Client already activated' });
    // }

    // Create user with client role
    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: (company.pic[0].email ?? '').toLowerCase(),
          password: '', // Empty password initially
          role: 'client',
          status: 'pending',
          name: company.pic[0].name || 'Client User',
        },
      });

      // Get or create default client role
      let clientRole = await tx.role.findFirst({
        where: { name: 'Client' },
      });

      if (!clientRole) {
        clientRole = await tx.role.create({
          data: {
            name: 'Client',
          },
        });
      }

      // Generate invite token
      const inviteToken = jwt.sign(
        { id: user.id, companyId },
        process.env.SESSION_SECRET as Secret,
        { expiresIn: '7d' }, // 7 day expiry for client setup
      );

      // Create admin record for client with Client role
      const admin = await tx.admin.create({
        data: {
          userId: user.id,
          inviteToken: inviteToken,
          roleId: clientRole.id,
          mode: 'normal',
        },
      });

      // Create client record
      const client = await tx.client.create({
        data: {
          userId: user.id,
          inviteToken: inviteToken,
          companyId: companyId, // Connect client to company
        },
      });

      return { user, admin, client, company };
    });

    // Send invitation email
    ClientInvitation(result.user.email, result.client.inviteToken!, result.company.name);

    // Log admin action
    const adminLogMessage = `Activated client for company ${company.name}`;
    logAdminChange(adminLogMessage, adminId, req);

    return res.status(200).json({
      message: 'Client activation email sent successfully',
      email: company.email,
    });
  } catch (error) {
    console.error('Client activation error:', error);
    return res.status(400).json({ message: 'Error activating client' });
  }
};

export const resendClientActivation = async (req: Request, res: Response) => {
  const { companyId } = req.params;
  const { picId } = req.body;
  const adminId = req.userId;

  try {
    if (!companyId) {
      return res.status(400).json({ message: 'Company ID is required' });
    }

    // Fetch company with PIC and Client relations
    const company = await prisma.company.findUnique({
      where: { id: companyId },
      include: {
        pic: true,
        clients: {
          include: { user: true },
        },
      },
    });

    if (!company) {
      return res.status(404).json({ message: 'Company not found' });
    }

    // Find the specific PIC by ID or use first PIC as fallback
    const pic = picId ? company.pic.find((p) => p.id === picId) : company.pic[0];

    if (!pic || !pic.email) {
      return res.status(400).json({ message: 'PIC email is required' });
    }

    // Find the client account by matching PIC email (normalize both sides)
    const client = company.clients.find((c) => c.user.email.toLowerCase() === pic.email?.toLowerCase());
    if (!client) {
      return res.status(404).json({
        message: 'Client account not found. Please activate client first.',
      });
    }

    // Validate client is pending
    if (client.user.status !== 'pending') {
      return res.status(400).json({ message: 'Client account is already active' });
    }

    // Generate new JWT token (7 day expiry)
    const newInviteToken = jwt.sign({ id: client.userId, companyId }, process.env.SESSION_SECRET as Secret, {
      expiresIn: '7d',
    });

    // Update Client and Admin records in transaction
    await prisma.$transaction(async (tx) => {
      await tx.client.update({
        where: { id: client.id },
        data: { inviteToken: newInviteToken },
      });

      // Update admin record if exists
      const admin = await tx.admin.findUnique({
        where: { userId: client.userId },
      });
      if (admin) {
        await tx.admin.update({
          where: { id: admin.id },
          data: { inviteToken: newInviteToken },
        });
      }
    });

    // Send email using existing helper
    ClientInvitation(client.user.email, newInviteToken, company.name);

    // Log admin action
    const adminLogMessage = `Resent activation email for client ${company.name}`;
    logAdminChange(adminLogMessage, adminId, req);

    return res.status(200).json({
      message: 'Activation email resent successfully',
      email: client.user.email,
    });
  } catch (error) {
    console.error('Resend client activation error:', error);
    return res.status(500).json({ message: 'Error resending activation email' });
  }
};

// Get clients by company ID with user details
export const getClientsByCompanyId = async (req: Request, res: Response) => {
  const { companyId } = req.params;

  try {
    const clients = await prisma.client.findMany({
      where: {
        companyId: companyId,
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            photoURL: true,
            role: true,
            status: true,
          },
        },
      },
    });

    // Map to a cleaner structure for frontend
    const mappedClients = clients.map((client) => ({
      id: client.user?.id,
      clientId: client.id,
      name: client.user?.name,
      email: client.user?.email,
      photoURL: client.user?.photoURL,
      role: client.user?.role,
      status: client.user?.status,
    }));

    return res.status(200).json(mappedClients);
  } catch (error) {
    console.error('Error fetching clients by company:', error);
    return res.status(500).json({ message: 'Error fetching clients' });
  }
};
