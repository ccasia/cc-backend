import nodemailer from 'nodemailer';

const user = process.env.SMTP_EMAIL || 'support@cultcreative.asia';
const pass = process.env.SMTP_PASSWORD;

const transport = nodemailer.createTransport({
  service: 'Gmail',
  host: 'smtp.gmail.com',
  secure: false,
  auth: {
    user: user,
    pass: pass,
  },
  //   tls: {
  //     rejectUnauthorized: false,
  //   },
});

// const mailOptions = {
//   from: {
//     name: 'Atiqah',
//     address: user,
//   },
//   to: 'afiq@nexea.co',
//   subject: 'Testing',
//   text: 'Hello Afiq',
//   html: `<b>Hello Afiq</b>`,
// };

// const sendMail = async (transport: any, mailOptions: any) => {
//   try {
//     await transport.sendMail(mailOptions);
//     //console.log(`Email has been sent.`);
//   } catch (error) {
//     //console.log(error);
//   }
// };

// sendMail(transport, mailOptions);

export interface CreatorProfile {
  profilePicUrl: string;
  name: string;
  instagramHandle: string;
  followers: string;
  engagement: string;
}

// Generic email sending function
export const sendEmail = async (mailOptions: { to: string; subject: string; html: string; from?: string }) => {
  try {
    await transport.sendMail({
      from: mailOptions.from || user,
      to: mailOptions.to,
      subject: mailOptions.subject,
      html: mailOptions.html,
    });
  } catch (error) {
    console.error('Error sending email:', error);
    throw error;
  }
};

const EMAIL_FOOTER_ICON_INSTAGRAM = 'https://api.iconify.design/mdi/instagram.svg?color=%238E8E93&width=64&height=64';
const EMAIL_FOOTER_ICON_LINKEDIN = 'https://api.iconify.design/mdi/linkedin.svg?color=%238E8E93&width=64&height=64';
const EMAIL_FOOTER_ICON_WEBSITE = 'https://api.iconify.design/mdi/web.svg?color=%238E8E93&width=64&height=64';
const EMAIL_FOOTER_SOCIAL_IMG =
  'width="32" height="32" style="width:32px;height:32px;display:block;border:0;outline:none;-ms-interpolation-mode:bicubic;"';

export const ClientInvitation = (email: string, inviteToken: string, companyName: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: '[Cult Creative] Welcome to Your Client Portal',
      html: `
        <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Verify Your Email Address</title>
        <style type="text/css">
          @import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&display=swap');
          @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap');
        </style>
      </head>
      <body style="margin: 0; padding: 0; background-color: #f0f2f5; font-family: 'Inter', Arial, sans-serif;">
         <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f0f2f5;">
          <tr>
            <td align="center" style="padding: 20px 10px;">
              <!-- Main Content Wrapper -->
              <table role="presentation" width="500" cellspacing="0" cellpadding="0" border="0" align="center" style="max-width: 400px; width: 100%; background-color: #ffffff; border-radius: 12px; overflow: hidden;">
                
                <!-- Header: Logo -->
                <tr>
                  <td style="padding: 30px 20px 10px 20px;">
                    <img src="https://drive.google.com/uc?id=1wbwEJp2qX5Hb9iirUQJVCmdpq-fg34oE" alt="Cult Creative Logo" width="120">
                  </td>
                </tr>

                <!-- Headline -->
                <tr>
                  <td style="padding: 10px 30px 20px 30px;">
                    <h1 style="margin: 0; font-family: 'Instrument Serif', Georgia, serif; font-size: 32px; color: #000000; font-weight: 400; line-height: 32px; ">
                      Welcome to Your Client Portal
                    </h1>
                  </td>
                </tr>

                <!-- Emoji Icon -->
                <tr>
                  <td align="center" style="padding: 10px 20px;">
                    <img src="https://drive.google.com/uc?id=13c5VhONNva9BMQIwXzn7t8stQrnT0OvV" alt="Rocket Icon" width="80" style="width: 80px; height: auto;">
                  </td>
                </tr>

                <!-- Body Text -->
                <tr>
                  <td style="padding: 20px 20px;">
                    <p style="margin: 0 0 15px 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5; text-transform: capitalize">
                      Hey <strong>${companyName}</strong>,
                    </p>
                    <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">
                      Awesome news your account’s all set up! 🙌<br>
                      <br>
                      For your final step click the button below  and set your password to get started!
                    </p>
                  </td>
                </tr>

                <!-- Main CTA Button -->
                <tr>
                  <td style="padding: 20px 20px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" width="100%">
                      <tr>
                        <td align="center" style="background-color: #1340FF; border-radius: 50px;">
                          <a href="${process.env.BASE_EMAIL_URL}/auth/jwt/client/setup-password?token=${inviteToken}" target="_blank" style="display: block; padding: 16px 20px; font-family: 'Inter', Arial, sans-serif; font-size: 16px; font-weight: bold; color: #ffffff; text-decoration: none; border-radius: 50px;">Confirm My Email</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Fallback Link -->
                <tr>
                  <td style="padding: 20px 20px;">
                    <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 14px; color: #919191; line-height: 1.5;">
                      This invitation will expire in 7 days.
                      <br>
                      If you didn't expect this invitation, you can safely ignore this email.
                    </p>
                  </td>
                </tr>

                <!-- Disclaimer -->
                <tr>
                  <td style="padding: 0 20px 20px 20px;">
                     <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 14px; color: #919191; line-height: 1.5;">
                      Didn't sign up for this? You can safely ignore this email and your account will not be created.
                    </p>
                  </td>
                </tr>


               <!-- Footer Section -->
                    <tr>
                      <td style="padding: 20px 20px 40px;">
                        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f7f7f7;">
                          
                        <!-- Social Icons -->
                          <tr>
                            <td align="center" style="padding: 20px 0 0;">
                              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                                <tr>
                                  <td style="padding: 0 15px;"><a href="https://www.instagram.com/cultcreativeasia/" target="_blank"><img src="${EMAIL_FOOTER_ICON_INSTAGRAM}" alt="Instagram" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                                  <td style="padding: 0 15px;"><a href="https://www.linkedin.com/company/cultcreativeapp/" target="_blank"><img src="${EMAIL_FOOTER_ICON_LINKEDIN}" alt="LinkedIn" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                                  <td style="padding: 0 15px;"><a href="https://www.cultcreative.asia" target="_blank"><img src="${EMAIL_FOOTER_ICON_WEBSITE}" alt="Website" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                                </tr>
                              </table>
                            </td>
                          </tr>
                          
                          <!-- Email Link -->
                          <tr>
                            <td align="center">
                              <a href="mailto:hello@cultcreative.asia" style="font-family: Arial, sans-serif; font-size: 14px; color: #333333; text-decoration: underline; font-weight: bold;">hello@cultcreative.asia</a>
                            </td>
                          </tr>
                          <!-- Company Info -->
                          <tr>
                            <td align="center">
                              <p style="padding: 20px; margin: 0; font-family: Arial, sans-serif; font-size: 11px; color: #aaaaaa; line-height: 1.5; text-decoration: none">
                                Cult Creative Sdn. Bhd.<br>
                                A-5-3A, Block A, Jaya One, Jln Profesor Diraja Ungku Aziz,<br>
                                Seksyen 13, 46200 Petaling Jaya, Selangor, Malaysia<br>
                                Copyright © ${new Date().getFullYear()} Cult Creative, All rights reserved
                              </p>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
              </table>
            </td>
          </tr>
        </table>
    </body>
        
      `,
    })
    .catch((err) => {
      return err;
    });
};

export const AdminInvitaion = (email: string, confirmationCode: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: '[Cult Creative] Please complete your registration',
      html: `
        <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>verfiy your account </title>
      </head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; background-color: #f4f4f4; margin: 0; padding: 0;">
        <div style="max-width: 600px; margin: auto; padding: 20px; background: #fff; border-radius: 5px; box-shadow: 0 0 10px rgba(0, 0, 0, 0.1);">
          <h1 style="margin: 0 0 20px;">Welcome to Cult Creative Platform!</h1>
          <p style="margin: 0 0 20px;">You have been invited to join our system as an admin.</p>
          <p style="margin: 0 0 20px;">Please click on the following link to complete your registration:</p>
          <a href="${process.env.BASE_EMAIL_URL}/auth/jwt/adminForm?token=${confirmationCode}" style="display: inline-block; padding: 10px 20px; background-color: #007bff; color: #fff; text-decoration: none; border-radius: 5px;">Complete Registration</a>
          <p style="margin: 20px 0 0;">If you did not request this invitation, please ignore this email.</p>
        </div>
      </body>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const AdminInvite = (email: string, inviteCode: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: '[Cult Creative] Please complete your registration',
      html: `
        <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>verfiy your account </title>
      </head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; background-color: #f4f4f4; margin: 0; padding: 0;">
        <div style="max-width: 600px; margin: auto; padding: 20px; background: #fff; border-radius: 5px; box-shadow: 0 0 10px rgba(0, 0, 0, 0.1);">
          <h1 style="margin: 0 0 20px;">Welcome to our  System!</h1>
          <p style="margin: 0 0 20px;">You have been invited to join our system as an admin.</p>
          <p style="margin: 0 0 20px;">Please click on the following link to complete your registration:</p>
          <a href="${process.env.BASE_EMAIL_URL}/admin/form/token=${inviteCode}" style="display: inline-block; padding: 10px 20px; background-color: #007bff; color: #fff; text-decoration: none; border-radius: 5px;">Complete Registration</a>
          <p style="margin: 20px 0 0;">If you did not request this invitation, please ignore this email.</p>
        </div>
      </body>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const creatorVerificationEmail = (email: string, confirmationToken: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: 'Your Cult Creative Sign in Link',
      html: `
      <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Email Template</title>
    <style>
      /* Reset styles */
      body, h1, p {
        margin: 0;
        padding: 0;
      }
  
      body {
        font-family: Arial, sans-serif;
        background-color: #f4f4f4;
        padding: 20px;
      }
  
      .container {
        max-width: 300px;
        margin: 0 auto;
        background-color: #ffffff;
        padding: 20px;
        border-radius: 10px;
        box-shadow: 0 0 10px rgba(0, 0, 0, 0.1);
      }
  
      h1 {
        color: #333333;
        margin-bottom: 20px;
      }
  
      p {
        color: #666666;
        margin-bottom: 20px;
        text-align:center;
        font-size: 13px;
      }
  
      .button {
        display: inline-block;
        padding: 10px 20px;
        background-color: #000000;
        text-decoration: none;
        border-radius: 5px;
        font-size: 13px;
        width: 80%;
      }
      
      .title{
          font-weight: bold;
          text-align: center;
      }
      
      .btn-container{
          text-align: center;
          margin: 20px 0;
          width: 100%;
      }

    </style>
  </head>
  <body>
    <div class="container">
      <h2 class="title">Cult Creative</h1>
      <hr />
      <p>To use Cult Creative Platform, click the verification button. This helps keep your account secure.</p>
      <div class="btn-container">
      <a href="${process.env.BASE_EMAIL_URL}/auth/verify/${confirmationToken}" class="button" style="color: white;background-color: black;">Verify my account</a>
      </div>        
      <p>You're receiving this email because you have an account in Cult Creative Platform. If you are not sure why you're receiving this, please contact us by replying to this email.</p>
      <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

      <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
          <tr style="text-align: center;">
              <td align="center" style="padding: 0 10px;">
                  <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                      <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                  </a>
              </td>
              <td align="center" style="padding: 0 10px;">
                  <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                      <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                  </a>
              </td>
              <td align="center" style="padding: 0 10px;">
                  <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                      <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                  </a>
              </td>
              <td align="center" style="padding: 0 10px;">
                  <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                      <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                  </a>
              </td>
          </tr>
      </table>

      <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
          <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
              <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
          </a>
          <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
          <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
      </div>
    </div>
  </body>
  </html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const mobileCreatorVerificationEmail = (email: string, code: string) => {
  return transport.sendMail({
    from: user,
    to: email,
    subject: `${code} is your Cult Creative verification code`,
    html: `
<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Verification code</title>
  </head>
  <body style="margin:0; padding:0; background-color:#f4f4f4; font-family:Arial, Helvetica, sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f4f4f4;">
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table role="presentation" width="360" cellspacing="0" cellpadding="0" border="0" style="max-width:360px; width:100%; background-color:#ffffff; border-radius:14px;">
            <tr>
              <td style="padding:32px 28px 28px; text-align:center;">
                <p style="margin:0 0 28px; font-size:15px; font-weight:700; letter-spacing:0.5px; color:#111111;">Cult Creative</p>

                <p style="margin:0 0 18px; font-size:14px; color:#666666;">Enter this code to verify your account</p>

                <div style="margin:0 0 18px; padding:18px 0; background-color:#f6f6f6; border-radius:10px;">
                  <span style="font-size:34px; font-weight:700; letter-spacing:10px; color:#111111; font-family:'Courier New', Courier, monospace; padding-left:10px;">${code}</span>
                </div>

                <p style="margin:0 0 28px; font-size:13px; color:#999999;">This code expires in 15 minutes.</p>

                <hr style="border:none; border-top:1px solid #eeeeee; margin:0 0 20px;" />

                <p style="margin:0; font-size:12px; line-height:18px; color:#999999;">If you didn't request this, you can safely ignore this email.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 28px 28px; text-align:center;">
                <p style="margin:0; font-size:11px; line-height:16px; color:#aaaaaa;">
                  202001018157 (1374477-W) &middot; ${new Date().getFullYear()} &copy; Cult Creative<br />
                  Need help? <a href="mailto:hello@cultcreative.asia" style="color:#0874dc; text-decoration:none;">hello@cultcreative.asia</a>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
    `,
  });
};

// Review links: proves the reviewer owns the email they gave before they can comment or decide.
// Deliberately names no campaign: anyone can type any address into a link.
export const reviewLinkVerificationEmail = (
  email: string,
  code: string,
  intro = 'Enter this code to confirm your email and leave feedback on the content you were sent',
) => {
  return transport.sendMail({
    from: user,
    to: email,
    subject: `${code} is your Cult Creative review code`,
    html: `
<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Review code</title>
  </head>
  <body style="margin:0; padding:0; background-color:#f4f4f4; font-family:Arial, Helvetica, sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f4f4f4;">
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table role="presentation" width="360" cellspacing="0" cellpadding="0" border="0" style="max-width:360px; width:100%; background-color:#ffffff; border-radius:14px;">
            <tr>
              <td style="padding:32px 28px 28px; text-align:center;">
                <p style="margin:0 0 28px; font-size:15px; font-weight:700; letter-spacing:0.5px; color:#111111;">Cult Creative</p>

                <p style="margin:0 0 18px; font-size:14px; color:#666666;">${intro}</p>

                <div style="margin:0 0 18px; padding:18px 0; background-color:#f6f6f6; border-radius:10px;">
                  <span style="font-size:34px; font-weight:700; letter-spacing:10px; color:#111111; font-family:'Courier New', Courier, monospace; padding-left:10px;">${code}</span>
                </div>

                <p style="margin:0 0 28px; font-size:13px; color:#999999;">This code expires in 10 minutes.</p>

                <hr style="border:none; border-top:1px solid #eeeeee; margin:0 0 20px;" />

                <p style="margin:0; font-size:12px; line-height:18px; color:#999999;">If you didn't request this, you can safely ignore this email.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 28px 28px; text-align:center;">
                <p style="margin:0; font-size:11px; line-height:16px; color:#aaaaaa;">
                  202001018157 (1374477-W) &middot; ${new Date().getFullYear()} &copy; Cult Creative<br />
                  Need help? <a href="mailto:hello@cultcreative.asia" style="color:#0874dc; text-decoration:none;">hello@cultcreative.asia</a>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
    `,
  });
};

export const clientVerificationEmail = (email: string, confirmationToken: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: 'Your Cult Creative Sign in Link',
      html: `
      <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Email Template</title>
    <style>
      /* Reset styles */
      body, h1, p {
        margin: 0;
        padding: 0;
      }
  
      body {
        font-family: Arial, sans-serif;
        background-color: #f4f4f4;
        padding: 20px;
      }
  
      .container {
        max-width: 300px;
        margin: 0 auto;
        background-color: #ffffff;
        padding: 20px;
        border-radius: 10px;
        box-shadow: 0 0 10px rgba(0, 0, 0, 0.1);
      }
  
      h1 {
        color: #333333;
        margin-bottom: 20px;
      }
  
      p {
        color: #666666;
        margin-bottom: 20px;
        text-align:center;
        font-size: 13px;
      }
  
      .button {
        display: inline-block;
        padding: 10px 20px;
        background-color: #000000;
        text-decoration: none;
        border-radius: 5px;
        font-size: 13px;
        width: 80%;
      }
      
      .title{
          font-weight: bold;
          text-align: center;
      }
      
      .btn-container{
          text-align: center;
          margin: 20px 0;
          width: 100%;
      }

    </style>
  </head>
  <body>
    <div class="container">
      <h2 class="title">Cult Creative</h1>
      <hr />
      <p>Welcome to Cult Creative! Click the verification button to activate your client account and start discovering amazing creators for your brand campaigns.</p>
      <div class="btn-container">
      <a href="${process.env.BASE_EMAIL_URL}/auth/verify/${confirmationToken}" class="button" style="color: white;background-color: black;">Verify my account</a>
      </div>        
      <p>You're receiving this email because you've registered as a client on Cult Creative Platform. If you are not sure why you're receiving this, please contact us by replying to this email.</p>
      <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

      <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
          <tr style="text-align: center;">
              <td align="center" style="padding: 0 10px;">
                  <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                      <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                  </a>
              </td>
              <td align="center" style="padding: 0 10px;">
                  <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                      <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                  </a>
              </td>
              <td align="center" style="padding: 0 10px;">
                  <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                      <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                  </a>
              </td>
              <td align="center" style="padding: 0 10px;">
                  <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                      <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                  </a>
              </td>
          </tr>
      </table>

      <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
          <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
              <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
          </a>
          <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
          <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
      </div>
    </div>
  </body>
  </html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

// Creator Notifications

export const shortlisted = (
  email: string,
  campaignName: string,
  creatorName: string,
  campaignId: string,
  campaignImage: string,
) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `🎉 You’ve Been Shortlisted for ${campaignName}!`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>🎉 You’ve Been Shortlisted for ${campaignName}</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">🎉 You’ve Been Shortlisted for ${campaignName}</h2>
        <img src=${campaignImage ?? 'https://drive.google.com/uc?id=1lpDBTeil5asnkSW7B7T7_77EFpTQJcva'} alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hi ${creatorName}, Congrats! You've been shortlisted for <a href="#" style="color: #0874dc;">${campaignName}</a>. Stay tuned for updates!</p>
        <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Campaign Details</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      console.log(err);
      return err;
    });
};

export const firstDraftDue = (
  email: string,
  campaignName: string,
  creatorName: string,
  campaignId: string,
  campaignImage: string,
) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `First Draft for ${campaignName} Due Soon`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>First Draft for ${campaignName} Due Soon</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">We Can't Wait To See Your Masterpiece 🎨</h2>
        <img src="${campaignImage ?? 'https://drive.google.com/uc?id=1lpDBTeil5asnkSW7B7T7_77EFpTQJcva'}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hey ${creatorName}, Your first draft is due soon—don't forget to submit it on the platform!</p>
        <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Campaign Details</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const feedbackOnDraft = (email: string, campaignName: string, creatorName: string, campaignId: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `Feedback on Your ${campaignName} Draft`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Feedback on Your ${campaignName} Draft</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">Feedback on Your ${campaignName} Draft</h2>
        <img src="https://drive.google.com/uc?id=1lpDBTeil5asnkSW7B7T7_77EFpTQJcva" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hi ${creatorName}, We’ve provided feedback on your draft.</p>
        <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Campaign Details</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const finalDraftDue = (
  email: string,
  campaignName: string,
  creatorName: string,
  campaignId: string,
  campaignImage: string,
) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `Final Draft for ${campaignName} Due Soon`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Final Draft for ${campaignName} Due Soon</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">Final Draft for ${campaignName} Due Soon</h2>
        <img src="${campaignImage}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hi ${creatorName}, A reminder that your final draft is due soon.</p>
        <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Campaign Details</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const approvalOfDraft = (
  email: string,
  campaignName: string,
  creatorName: string,
  campaignId: string,
  campaignImage: string,
) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `Your Draft for ${campaignName} Is Approved!`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Good news—they loved your draft 🤩</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
      <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">Good news—they loved your draft 🤩</h2>
        <img src="${campaignImage}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hey ${creatorName},</p>
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Your draft has been approved. Keep up the good work!</p>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const postingSchedule = (
  email: string,
  campaignName: string,
  creatorName: string,
  campaignId: string,
  campaignImage: string,
) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `New Posting Schedule for ${campaignName}`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>New Posting Schedule for ${campaignName}</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">Are You Ready To Post? 👀</h2>
        <img src="${campaignImage}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hey ${creatorName}, Your posting schedule is now available. Check it out on the platform!</p>
        <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Campaign Details</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const tracking = (
  email: string,
  campaignName: string,
  creatorName: string,
  trackingNumber: string,
  campaignId: string,
  campaignImage: string,
) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `Logistics Submitted for ${campaignName}`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Logistics Submitted for ${campaignName}</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">Logistics Submitted for ${campaignName}</h2>
        <img src="${campaignImage}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hi ${creatorName}, Your logistics have been submitted, tracking number ${trackingNumber}.</p>
        <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Campaign Details</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const deliveryConfirmation = (
  email: string,
  campaignName: string,
  creatorName: string,
  campaignId: string,
  campaignImage: string,
) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `Logistics Delivered for ${campaignName}`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Logistics Delivered for ${campaignName}</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">Logistics Delivered for ${campaignName}</h2>
        <img src="${campaignImage}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hi ${creatorName}, The logistics have been delivered.</p>
        <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Campaign Details</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const creatorInvoice = (email: string, campaignName: string, creatorName: string, campaignImage: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `Your Invoice for ${campaignName} Is Ready!`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Invoice Generated for ${campaignName}</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">You'll Be Getting Paid Soon 💰</h2>
        <img src="${campaignImage}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hey ${creatorName},</p>
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Get excited, an invoice has been generated for your campaign!</p>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const rejectInvoiceEmail = async (email: string, campaignName: string, reason: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `⚠️ Whoops, Invoice Rejected!`,
      html: `
        <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>⚠️ Whoops, Invoice Rejected!</title>
        </head>
        
        <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
        <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
        <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
              <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
        </div>
          <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">⚠️ Whoops, Invoice Rejected!</h2>
          <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Your invoice for ${campaignName} has been rejected due to ${reason}. Please amend details Payment Details to get paid! </p>
          <a href="${process.env.BASE_EMAIL_URL}/dashboard/user/profile/payment" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">Edit Payment Details</a>
          <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
          <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>
  
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
              <tr>
                  <td align="center" style="padding: 0 10px;">
                      <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                          <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                      </a>
                  </td>
                  <td align="center" style="padding: 0 10px;">
                      <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                          <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                      </a>
                  </td>
                  <td align="center" style="padding: 0 10px;">
                      <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                          <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                      </a>
                  </td>
                  <td align="center" style="padding: 0 10px;">
                      <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                          <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                      </a>
                  </td>
              </tr>
          </table>
  
          <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
              <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                  <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
              </a>
              <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
              <p>If you have any questions, please email us at <a href="mailto:hello@cultcreative.asia" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">hello@cultcreative.asia</a> or send us a text on <a href="https://api.whatsapp.com/send/?phone=60162678757&text&type=phone_number&app_absent=0" style="color: #0874dc; font-weight: bold; font-size: 12px; text-decoration: none;">Whatsapp at +60162678757</a>.</p>
          </div>
      </div>
  
  </body>
  </html>
            `,
    })
    .catch((err) => {
      console.log(err);
      return err;
    });
};

export const sentAgreement = (
  email: string,
  campaignName: string,
  campaignId: string,
  campaignImage: string,
  creatorName: string,
) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `🎉 Confirm Your Spot in ${campaignName}`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>🎉 Confirm Your Spot in${campaignName}</title>
      <style type="text/css">
          @import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&display=swap');
          @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400&display=swap');
      </style>
      </head>
            <body style="margin: 0; padding: 0; background-color: #f0f2f5; font-family: Arial, sans-serif;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f0f2f5;">
          <tr>
            <td align="center" style="padding: 20px 10px;">
              <!-- Main Content Wrapper -->
              <table role="presentation" width="500" cellspacing="0" cellpadding="0" border="0" align="center" style="max-width: 600px; width: 100%; background-color: #ffffff; border-radius: 8px; overflow: hidden;">

                <!-- Header: Logo -->
                <tr>
                  <td>
                    <img src="https://drive.google.com/uc?id=1wbwEJp2qX5Hb9iirUQJVCmdpq-fg34oE" alt="Cult Creative Logo" width="100" style="display: block; width: 100px; padding: 20px 20px 10px 20px;">
                  </td>
                </tr>

                <!-- Headline -->
                <tr>
                  <td style="padding: 20px 20px; text-align: left;">
                    <h1 style="margin: 0; font-family: 'Instrument Serif', Georgia, 'Times New Roman', Times, serif; font-size: 28px; color: #1c1e21; font-weight: 400; line-height: 36px;">
                      🎉 Confirm Your Spot in ${campaignName} ✨
                    </h1>
                  </td>
                </tr>

                <!-- Campaign Image -->
                <tr>
                  <td style="padding: 20px 20px;">
                    <img src="${campaignImage}" alt="Campaign Image" width="520" style="display: block; width: 100%; height: auto; border-radius: 8px;">
                  </td>
                </tr>

                <!-- Body Text -->
                <tr>
                  <td style="padding: 20px 40px; text-align: center;">
                    <p style="margin: 0; font-family: 'Inter', Arial, Helvetica, san-serif; font-size: 16px; color: #333333; line-height: 20px;">
                      Hi ${creatorName}, Congrats! You've been shortlisted for <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" target="_blank" style="color: #007bff; text-decoration: none;">${campaignName}</a>.
                      <br>
                      Stay tuned for updates!
                    </p>
                  </td>
                </tr>

                <!-- CTA Button -->
                <tr>
                  <td style="padding: 20px 20px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" width="100%">
                      <tr>
                        <td align="center" style="background-color: #1c4dff; border-radius: 50px;">
                          <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/VUquQR/HJUboKDBwJi71KQ==/manage/detail/${campaignId}" target="_blank" style="display: inline-block; padding: 16px 40px; font-family: Arial, sans-serif; font-size: 18px; font-weight: bold; color: #ffffff; text-decoration: none; border-radius: 50px;">View Campaign Details</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Footer Section -->
                <tr>
                  <td style="padding: 20px 20px 40px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f7f7f7;">
                      <!-- Social Icons -->
                      <tr>
                        <td align="center" style="padding: 20px 0 0;">
                          <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                            <tr>
                              <td style="padding: 0 15px;"><a href="https://www.instagram.com/cultcreativeasia/" target="_blank"><img src="https://drive.google.com/uc?id=1OA2BS5tMo30D_OG-u78ZgpOcLw5BAv1F" alt="Instagram" width="28"></a></td>
                              <td style="padding: 0 15px;"><a href="https://www.linkedin.com/company/cultcreativeapp/" target="_blank"><img src="https://drive.google.com/uc?id=1qIDwkECdjVjm2ILZCSdHrhzJ4YspKzMX" alt="LinkedIn" width="28"></a></td>
                              <td style="padding: 0 15px;"><a href="https://www.cultcreative.asia" target="_blank"><img src="https://drive.google.com/uc?id=1FcowsKfDi6EpQF8n59VcG7zU5Txe8NMA" alt="Website" width="28"></a></td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                      <!-- Email Link -->
                      <tr>
                        <td align="center" style="padding-bottom: 15px;">
                          <a href="mailto:hello@cultcreative.asia" style="font-family: Arial, sans-serif; font-size: 14px; color: #333333; text-decoration: underline; font-weight: bold;">hello@cultcreative.asia</a>
                        </td>
                      </tr>
                      <!-- Company Info -->
                      <tr>
                        <td align="center">
                          <p style="margin: 0; font-family: Arial, sans-serif; font-size: 11px; color: #aaaaaa; line-height: 1.5;">
                            Cult Creative Sdn. Bhd.<br>
                            A-5-3A, Block A, Jaya One, Jln Profesor Diraja Ungku Aziz,<br>
                            Seksyen 13, 46200 Petaling Jaya, Selangor, Malaysia<br>
                            Copyright © ${new Date().getFullYear()} Cult Creative, All rights reserved
                          </p>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
      `,
    })
    .catch((err) => {
      console.log(err);
      return err;
    });
};

// Admin Notifications

export const csmAdminInvoice = (email: string, campaignName: string, adminName: string, campaignImage: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `Invoice Generated for ${campaignName}`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Invoice Generated for ${campaignName}</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">Invoice Generated for ${campaignName}</h2>
        <img src="${campaignImage}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hi ${adminName}, An invoice has been generated.</p>
        <a href="#" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Invoice on Dashboard</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you encounter any issues, please access the <a href="#">Dashboard</a> and navigate to the Campaign section for detailed information.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const financeAdminInvoice = (email: string, campaignName: string, adminName: string, campaignImage: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: `New Invoice Generated for ${campaignName}`,
      html: `
      <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>New Invoice Generated for ${campaignName}</title>
      </head>
      
      <body style="margin: 0; padding: 20px; background-color: #f5f5f7; font-family: Arial, sans-serif;">
      <div class="container" style="max-width: 420px; margin: 0 auto; background-color: #ffffff; padding: 40px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1); border: 0.1px dashed #777777; border-radius: 10px;">
      <div class="header" style="display: flex; align-items: center; margin-bottom: 30px;">
            <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Company Logo" class="logo" style="max-width: 150px; margin-right: 30px;">
      </div>
        <h2 style="color: #686464; font-size: 24px; font-weight: bold; margin-top: 40px; margin-bottom: 40px;">New Invoice Generated for ${campaignName}</h2>
        <img src="${campaignImage}" alt="Campaign Image" class="campaign-image" style="display: block; width: 100%; max-height: 300px; object-fit: cover; margin: 30px 0;">
        <p style="color: #686464; text-align: left; font-size: 14px; line-height: 1.6; font-family: 'Roboto', sans-serif;">Hi ${adminName}, A new invoice has been generated.</p>
        <a href="#" class="button" style="display: inline-block; padding: 15px 30px; background-color: #0874dc; text-decoration: none; border-radius: 6px; font-size: 16px; color: #ffffff; text-align: center; margin: 30px auto; display: block; font-weight: bold; transition: background-color 0.3s;">View Invoice on Dashboard</a>
        <div class="separator" style="border-top: 1px solid #ddd; margin: 35px 0;"></div>
        <p id="slogan" style="color: #686464; font-size: 12px; padding-top: 0px; display: block; text-align: center; font-weight: bold; margin-bottom: 20px;">Where Brands and Creatives Co-create</p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin-bottom: 20px;">
            <tr>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.instagram.com/cultcreativeasia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1WTjbjcjJ7JW_gC5rL426nLs_EmZi98Qp" alt="Instagram" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.youtube.com/@cultcreativeapp" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=18P3sGw7JTbeHIZVYA1XB_psp9bZvngHr" alt="YouTube" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.facebook.com/CultCreativeAsia/" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=15qY40yjw3Jeh5BoKUkjj6730RsolyK9E" alt="Facebook" style="width: 25px; height: auto;">
                    </a>
                </td>
                <td align="center" style="padding: 0 10px;">
                    <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                        <img src="https://drive.google.com/uc?id=1yt8fs0K1om0wsHD8LWFFysovkeIMgmg2" alt="Website" style="width: 25px; height: auto;">
                    </a>
                </td>
            </tr>
        </table>

        <div class="footer" style="font-size: 12px; color: #686464; text-align: left; margin-top: 40px; padding: 0 20px; position: relative;">
            <a href="https://www.cultcreative.asia" target="_blank" style="text-decoration: none;">
                <img src="https://drive.google.com/uc?id=13ICuo00aWLG8XUikZ_6vSP7ej_CFQdjQ" alt="Footer Logo" style="max-width: 60px; display: block;">
            </a>
            <p id="company-reg" style="color: #686464; font-size: 11px; padding-top: 0px;">202001018157 (1374477-W) <br> 2024 &copy; Cult Creative. All Rights Reserved.</p>
            <p>If you encounter any issues, please access the <a href="#">Dashboard</a> and navigate to the Campaign section for detailed information.</p>
        </div>
    </div>

</body>
</html>
          `,
    })
    .catch((err) => {
      return err;
    });
};

export const forgetPasswordEmail = (email: string, token: string, name?: string) => {
  transport
    .sendMail({
      from: user,
      to: email,
      subject: '[Cult Creative] Reset your password',
      html: `
       <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Password Reset</title>
    <style>
        body {
            font-family: Arial, sans-serif;
            background-color: #f4f4f4;
            color: #333;
        }
        .container {
            width: 100%;
            max-width: 600px;
            margin: 0 auto;
            background-color: #fff;
            padding: 20px;
            border-radius: 10px;
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
        }
        h2 {
            color: #007BFF;
        }
        p {
            font-size: 16px;
        }
        a.button {
            display: inline-block;
            padding: 10px 20px;
            margin-top: 20px;
            background-color: #007BFF;
            color: #fff;
            text-decoration: none;
            border-radius: 5px;
        }
        a.button:hover {
            background-color: #0056b3;
        }
        .footer {
            margin-top: 30px;
            font-size: 12px;
            color: #888;
        }
    </style>
</head>
<body>
    <div class="container">
        <h2>Password Reset Request</h2>
        <p>Hello ${name},</p>
        <p>We received a request to reset the password for your account at <strong>Cult Creative Platform</strong>. If you did not request a password reset, please ignore this email.</p>
        <p>To reset your password, click the button below:</p>
        <a href="${process.env.BASE_EMAIL_URL}/auth/jwt/new-password?token=${token}" class="button">Reset Password</a>
        <p>Or copy and paste this URL into your browser:</p>
        <p><a href="${process.env.BASE_EMAIL_URL}/auth/jwt/new-password?token=${token}">${process.env.BASE_EMAIL_URL}/auth/jwt/new-password?token=${token}</a></p>
        <p>This link will expire in 15 minutes for security reasons.</p>
        <p>If you continue to have trouble, please contact our support team.</p>
        <p>Thank you,<br>The Cult Creative Team</p>
        <div class="footer">
            <p>&copy; Cult Creative Platform. All rights reserved.</p>
        </div>
    </div>
</body>
          `,
    })
    .catch((err) => {
      console.log('ERROR', err);
      return err;
    });
};

// Client Notifications
export const csShortlistCreators = (
  email: string,
  companyName: string,
  actionCount: number,
  creators: CreatorProfile[],
  campaignId: string,
) => {
  const creatorList = creators
    .map(
      (creator) => `
   <tr>
    <td style="padding: 10px 20px 0;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
        <tr>
          <td style="padding-bottom: 0;">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border: 1px solid #e7e7e7; border-radius: 12px;">
              <tr>
                  <td style="padding: 16px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td width="50" valign="top" style="padding-right: 15px;">
                          <img src="${creator.profilePicUrl}" alt="${creator.name}" width="32" style="width: 32px; border-radius: 50%;">
                        </td>
                        <td valign="top">
                          <p style="margin: 0 0 4px 0; font-family: 'Inter', Arial, sans-serif; font-size: 14px; color: #1c1e21; font-weight: 600;">${creator.name}</p>
                          <p style="margin: 0 0 8px 0; font-family: 'Inter', Arial, sans-serif; font-size: 12px; color: #888888;"> @${creator.instagramHandle}</p>
                        </td>
                      </tr>
                      <tr>
                        <td colspan="3" style="padding-left: 65px">
                          <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 12px; color: #231F23;">
                            <img src="https://drive.google.com/uc?id=1C-IM3zn9n_4AWu6d39XSuykmWrh-Y5Fm" alt="Followers" width="12" style="vertical-align: middle; margin-right: 4px;"> ${creator.followers} Followers 
                            <img src="https://drive.google.com/uc?id=1ixJAl-1g3p4LXfOmP3l3WgSCSKZlH_-R" alt="Engagement" width="12" style="vertical-align: middle; margin-right: 4px;"> ${creator.engagement} Engagement
                          </p>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
            </table>
          </td>
        </tr>
      </table>
    </td>
  </tr>
  `,
    )
    .join('');

  transport
    .sendMail({
      from: user,
      to: email,
      subject: `📣 You have ${actionCount} pending actions for your campaign`,
      html: `
      <!DOCTYPE html>
      <html>
        <head>
        <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>You Have Pending Actions</title>
            <style type="text/css">
              @import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&display=swap');
              @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap');
            </style>
        </head>
        <body style="margin: 0; padding: 0; background-color: #f0f2f5; font-family: 'Inter', Arial, sans-serif;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f0f2f5;">
              <tr>
                <td align="center" style="padding: 20px 10px;">
                  <!-- Main Content Wrapper -->
                  <table role="presentation" width="400" cellspacing="0" cellpadding="0" border="0" align="center" style="max-width: 400px; width: 100%; background-color: #ffffff; border-radius: 12px; overflow: hidden;">
                    
                    <!-- Header: Logo -->
                    <tr>
                      <td style="padding: 30px 20px 10px 20px;">
                        <img src="https://drive.google.com/uc?id=1wbwEJp2qX5Hb9iirUQJVCmdpq-fg34oE" alt="Cult Creative Logo" width="120">
                      </td>
                    </tr>

                    <!-- Headline -->
                    <tr>
                      <td style="padding: 20px 20px 20px 20px;">
                        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                          <tr>
                            <td valign="middle">
                              <h1 style="margin: 0; font-family: 'Instrument Serif', Georgia, serif; font-size: 32px; color: #1c1e21; font-weight: 400; line-height: 1.2;">
                                📢 You Have ${actionCount} Pending Actions
                              </h1>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>

                    <!-- Body Text -->
                    <tr>
                      <td style="padding: 20px 20px 20px 20px;">
                        <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #333333; line-height: 1.5;">
                          Hi <strong>${companyName}</strong>,
                        </p>
                        <p style="margin: 10px 0 0 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #333333; line-height: 1.2;">
                          We've shared some creator profiles for your campaign.
                        </p>
                      </td>
                    </tr>
                    ${creatorList}

                    <!-- Main CTA Button -->
                    <tr>
                      <td style="padding: 20px 20px;">
                        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" width="100%">
                          <tr>
                            <td align="center" style="background-color: #1c4dff; border-radius: 50px;">
                              <a href="${process.env.BASE_EMAIL_URL}/dashboard/campaign/details/${campaignId}?tab=creator-master-list" target="_blank" style="display: block; padding: 16px 20px; font-family: 'Inter', Arial, sans-serif; font-size: 16px; font-weight: bold; color: #ffffff; text-decoration: none; border-radius: 50px;">Review Creators</a>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>

                    <!-- Closing Text -->
                    <tr>
                      <td style="padding: 20px 20px 20px 20px;">
                        <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #333333; line-height: 1.2;">
                          Looking forward to your selections,
                          <br>
                          Cult Creative.
                        </p>
                      </td>
                    </tr>

                    <!-- Footer Section -->
                    <tr>
                      <td style="padding: 20px 20px 40px;">
                        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f7f7f7;">
                          
                        <!-- Social Icons -->
                          <tr>
                            <td align="center" style="padding: 20px 0 0;">
                              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                                <tr>
                                  <td style="padding: 0 15px;"><a href="https://www.instagram.com/cultcreativeasia/" target="_blank"><img src="${EMAIL_FOOTER_ICON_INSTAGRAM}" alt="Instagram" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                                  <td style="padding: 0 15px;"><a href="https://www.linkedin.com/company/cultcreativeapp/" target="_blank"><img src="${EMAIL_FOOTER_ICON_LINKEDIN}" alt="LinkedIn" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                                  <td style="padding: 0 15px;"><a href="https://www.cultcreative.asia" target="_blank"><img src="${EMAIL_FOOTER_ICON_WEBSITE}" alt="Website" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                                </tr>
                              </table>
                            </td>
                          </tr>
                          
                          <!-- Email Link -->
                          <tr>
                            <td align="center">
                              <a href="mailto:hello@cultcreative.asia" style="font-family: Arial, sans-serif; font-size: 14px; color: #333333; text-decoration: underline; font-weight: bold;">hello@cultcreative.asia</a>
                            </td>
                          </tr>
                          <!-- Company Info -->
                          <tr>
                            <td align="center">
                              <p style="padding: 20px; margin: 0; font-family: Arial, sans-serif; font-size: 11px; color: #aaaaaa; line-height: 1.5; text-decoration: none">
                                Cult Creative Sdn. Bhd.<br>
                                A-5-3A, Block A, Jaya One, Jln Profesor Diraja Ungku Aziz,<br>
                                Seksyen 13, 46200 Petaling Jaya, Selangor, Malaysia<br>
                                Copyright © ${new Date().getFullYear()} Cult Creative, All rights reserved
                              </p>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
                    </table>
                  </td>
                </tr>
              </table>
          </body>
        </html>
      `,
    })
    .catch((err) => {
      return err;
    });
};

/** Row data for {@link sendCreatorApprovalListEmail} (public approval link flow). */
export interface ApprovalListEmailCreatorRow {
  name: string;
  profilePicUrl: string;
  instagramDisplay: string | null;
  tiktokDisplay: string | null;
  statsLine: string;
}

function escapeHtmlForEmail(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/**
 * Mobile-friendly approval request email: matches ClientInvitation / csShortlistCreators styling;
 * primary CTA points at the tokenized public approval URL (same as “copy link” in the app).
 */
export const sendCreatorApprovalListEmail = async (params: {
  to: string;
  approverName: string;
  senderName?: string;
  campaignName: string;
  approvalLink: string;
  creators: ApprovalListEmailCreatorRow[];
}): Promise<void> => {
  const { to, approverName, senderName, campaignName, approvalLink, creators } = params;
  const safeApprover = escapeHtmlForEmail(approverName.trim() || 'there');
  const trimmedSender = senderName?.trim();
  const safeSender = trimmedSender ? escapeHtmlForEmail(trimmedSender) : '';
  const safeCampaign = escapeHtmlForEmail(campaignName);
  const safeHref = escapeHtmlAttr(approvalLink);

  const bodyPara1 = trimmedSender
    ? `Your campaign manager <strong>${safeSender}</strong> has put together a shortlist of creators for <strong>${safeCampaign}</strong>.`
    : `Your campaign manager has put together a shortlist of creators for <strong>${safeCampaign}</strong>.`;
  const bodyPara2 = trimmedSender
    ? `Please review these profiles and approve or reject each creator so <strong>${safeSender}</strong> can proceed with campaign execution.`
    : `Please review these profiles and approve or reject each creator so your campaign manager can proceed with campaign execution.`;

  const creatorRows = creators
    .map((c) => {
      const safeName = escapeHtmlForEmail(c.name);
      const safePic = escapeHtmlAttr(c.profilePicUrl);
      const safeStats = escapeHtmlForEmail(c.statsLine);
      const ig = c.instagramDisplay ? escapeHtmlForEmail(c.instagramDisplay) : '';
      const tk = c.tiktokDisplay ? escapeHtmlForEmail(c.tiktokDisplay) : '';
      const handlesHtml =
        c.instagramDisplay || c.tiktokDisplay
          ? `<p style="margin:4px 0 0 0;font-family:'Inter',Arial,sans-serif;font-size:11px;line-height:1.35;color:#636366;">
          ${
            c.instagramDisplay
              ? `<span style="white-space:nowrap;"><img src="https://cdn.simpleicons.org/instagram/8E8E93" alt="" width="12" height="12" style="vertical-align:middle;margin-right:3px;">${ig}</span>`
              : ''
          }
          ${c.instagramDisplay && c.tiktokDisplay ? `<span style="color:#D1D1D6;margin:0 5px;">|</span>` : ''}
          ${
            c.tiktokDisplay
              ? `<span style="white-space:nowrap;"><img src="https://cdn.simpleicons.org/tiktok/8E8E93" alt="" width="12" height="12" style="vertical-align:middle;margin-right:3px;">${tk}</span>`
              : ''
          }
        </p>`
          : '';

      return `
   <tr>
    <td align="center" style="padding: 4px 20px 0;">
      <table role="presentation" width="315" cellspacing="0" cellpadding="0" border="0" align="center" style="width:315px;max-width:100%;border-collapse:separate;background-color:#ffffff;border:1px solid #ebebeb;border-radius:8px;box-shadow:0px -3px 0px 0px #ebebeb inset;">
        <tr>
          <td style="padding:12px;height:80px;max-height:80px;overflow:hidden;vertical-align:top;">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
              <tr>
                <td width="40" valign="top" style="padding:0 4px 0 0;width:40px;">
                  <img src="${safePic}" alt="" width="40" height="40" style="width:40px;height:40px;border-radius:50%;object-fit:cover;display:block;">
                </td>
                <td valign="top" style="padding:0;">
                  <p style="margin:0 0 2px 0;font-family:'Inter',Arial,sans-serif;font-size:14px;line-height:1.15;color:#221f20;font-weight:600;">${safeName}</p>
                  ${handlesHtml}
                  <p style="margin:4px 0 0 0;font-family:'Inter',Arial,sans-serif;font-size:11px;line-height:1.3;color:#3a3a3c;">${safeStats}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </td>
  </tr>`;
    })
    .join('');

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>📢  Input needed! Creator shortlist ready for review</title>
<style type="text/css">
  @import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&display=swap');
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap');
  /* Match public approval page campaign name: Instrument Serif, ~2.2rem / ~1.15rem, weight 550 */
  .approval-email-headline { font-family: 'Instrument Serif', Georgia, 'Times New Roman', serif !important; font-size: 35px !important; font-weight: 550 !important; line-height: 1.1 !important; color: #000000 !important; margin: 0 !important; }
  @media only screen and (max-width: 480px) {
    .approval-email-headline { font-size: 18.4px !important; line-height: 1.15 !important; }
  }
</style>
</head>
<body style="margin: 0; padding: 0; background-color: #f8f9fb; font-family: 'Inter', Arial, sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f8f9fb;">
  <tr>
    <td align="center" style="padding: 16px 10px;">
      <table role="presentation" width="400" cellspacing="0" cellpadding="0" border="0" align="center" style="max-width: 400px; width: 100%; background-color: #ffffff; border-radius: 12px; overflow: hidden;">
        <tr>
          <td style="padding: 24px 20px 8px 20px;">
            <img src="https://drive.google.com/uc?id=1wbwEJp2qX5Hb9iirUQJVCmdpq-fg34oE" alt="Cult Creative" width="120" style="display:block;">
          </td>
        </tr>
        <tr>
          <td style="padding: 12px 20px 8px 20px;">
            <h1 class="approval-email-headline" style="margin: 0; font-family: 'Instrument Serif', Georgia, 'Times New Roman', serif; font-size: 35px; color: #000000; font-weight: 550; line-height: 1.1;">
              📢  Input needed! Creator shortlist ready for review
            </h1>
          </td>
        </tr>
        <tr>
          <td style="padding: 16px 20px 8px 20px;">
            <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #333333; line-height: 1.5;">
              Hi <strong>${safeApprover}</strong>,
            </p>
            <p style="margin: 12px 0 0 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #333333; line-height: 1.45;">
              ${bodyPara1}
            </p>
          </td>
        </tr>
        ${creatorRows}
        <tr>
          <td style="padding: 16px 20px 8px 20px;">
            <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #333333; line-height: 1.45;">
              ${bodyPara2}
            </p>
          </td>
        </tr>
        <tr>
          <td align="center" style="padding: 20px 20px 12px 20px;">
            <table role="presentation" width="315" cellspacing="0" cellpadding="0" border="0" align="center" style="width:315px;max-width:100%;border-collapse:separate;">
              <tr>
                <td align="center" height="48" valign="middle" style="height:48px;background-color:#1340ff;border-radius:32px;box-shadow:0px -3px 0px 0px rgba(0,0,0,0.45) inset, 0px 0px 0px 2px #e7e7e7;mso-line-height-rule:exactly;">
                  <a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="display:block;padding:10px 16px 13px 16px;font-family:'Inter',Arial,sans-serif;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:32px;line-height:1.2;text-align:center;">Review Creators</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding: 8px 20px 24px 20px;">
            <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #333333; line-height: 1.45;">
              You'll be able to approve or reject individual creators from the review page.
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding: 0 0 32px 0;">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f7f7f7;">
              <tr>
                <td align="center" style="padding: 20px 0 0;">
                  <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                    <tr>
                      <td style="padding: 0 15px;"><a href="https://www.instagram.com/cultcreativeasia/" target="_blank" rel="noopener noreferrer"><img src="${EMAIL_FOOTER_ICON_INSTAGRAM}" alt="Instagram" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                      <td style="padding: 0 15px;"><a href="https://www.linkedin.com/company/cultcreativeapp/" target="_blank" rel="noopener noreferrer"><img src="${EMAIL_FOOTER_ICON_LINKEDIN}" alt="LinkedIn" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                      <td style="padding: 0 15px;"><a href="https://www.cultcreative.asia" target="_blank" rel="noopener noreferrer"><img src="${EMAIL_FOOTER_ICON_WEBSITE}" alt="Website" ${EMAIL_FOOTER_SOCIAL_IMG}></a></td>
                    </tr>
                  </table>
                </td>
              </tr>
              <tr>
                <td align="center" style="padding: 12px 16px 0 16px;">
                  <a href="mailto:hello@cultcreative.asia" style="font-family: Arial, sans-serif; font-size: 14px; color: #333333; text-decoration: underline; font-weight: bold;">hello@cultcreative.asia</a>
                </td>
              </tr>
              <tr>
                <td align="center">
                  <p style="padding: 16px 20px 24px 20px; margin: 0; font-family: Arial, sans-serif; font-size: 11px; color: #aaaaaa; line-height: 1.5;">
                    Cult Creative — Empowering creators to shape the future of brands.<br><br>
                    Cult Creative Sdn. Bhd.<br>
                    A-5-3A, Block A, Jaya One, Jln Profesor Diraja Ungku Aziz,<br>
                    Seksyen 13, 46200 Petaling Jaya, Selangor, Malaysia<br>
                    Copyright © ${new Date().getFullYear()} Cult Creative, All rights reserved
                  </p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  await sendEmail({
    to,
    subject: `[Cult Creative] 📢  Input needed! Creator shortlist ready for review`,
    html,
  });
};

export const bdDraftCreated = async (payload: {
  to: string;
  bdName: string;
  brandName: string;
  campaignId: string;
}) => {
  const { to, bdName, brandName, campaignId } = payload;
  const editUrl = `${process.env.BASE_EMAIL_URL}/dashboard/campaign/manage/edit/${campaignId}`;

  try {
    await transport.sendMail({
      from: user,
      to,
      subject: `[Cult Creative] New draft campaign from ${brandName}`,
      html: `
          <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>New Draft Campaign</title>
            <style type="text/css">
              @import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&display=swap');
              @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap');
            </style>
          </head>
          <body style="margin: 0; padding: 0; background-color: #f0f2f5; font-family: 'Inter', Arial, sans-serif;">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f0f2f5;">
              <tr>
                <td align="center" style="padding: 20px 10px;">
                  <table role="presentation" width="500" cellspacing="0" cellpadding="0" border="0" align="center" style="max-width: 400px; width: 100%; background-color: #ffffff;
                    border-radius: 12px; overflow: hidden;">

                    <!-- Header: Logo -->
                    <tr>
                      <td style="padding: 30px 20px 10px 20px;">
                        <img src="https://drive.google.com/uc?id=1wbwEJp2qX5Hb9iirUQJVCmdpq-fg34oE" alt="Cult Creative Logo" width="120">
                      </td>
                    </tr>

                    <!-- Headline -->
                    <tr>
                      <td style="padding: 10px 30px 20px 30px;">
                        <h1 style="margin: 0; font-family: 'Instrument Serif', Georgia, serif; font-size: 32px; color: #000000; font-weight: 400; line-height: 36px;">
                          A new draft just landed
                        </h1>
                      </td>
                    </tr>

                    <!-- Icon -->
                    <tr>
                      <td align="center" style="padding: 10px 20px;">
                        <img src="https://drive.google.com/uc?id=13c5VhONNva9BMQIwXzn7t8stQrnT0OvV" alt="Rocket Icon" width="80" style="width: 80px; height: auto;">
                      </td>
                    </tr>

                    <!-- Body -->
                    <tr>
                      <td style="padding: 20px 20px;">
                        <p style="margin: 0 0 15px 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">
                          Hey <strong>${bdName}</strong>,
                        </p>
                        <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">
                          <strong>${brandName}</strong> just submitted a campaign brief through your invite link.<br><br>
                          We've spun it up as a draft in your account. Open it to fill in the remaining details, attach a package, and send it over for CSM review.
                        </p>
                      </td>
                    </tr>

                    <!-- CTA -->
                    <tr>
                      <td style="padding: 20px 20px;">
                        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" width="100%">
                          <tr>
                            <td align="center" style="background-color: #1340FF; border-radius: 50px;">
                              <a href="${editUrl}" target="_blank" style="display: block; padding: 16px 20px; font-family: 'Inter', Arial, sans-serif; font-size: 16px; font-weight:
                                 bold; color: #ffffff; text-decoration: none; border-radius: 50px;">Open Draft Campaign</a>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>

                    <!-- Footer note -->
                    <tr>
                      <td style="padding: 20px 20px;">
                        <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 14px; color: #919191; line-height: 1.5;">
                          This draft is only visible to you until you submit it for CSM review.
                        </p>
                      </td>
                    </tr>

                    <!-- Footer -->
                    <tr>
                      <td style="padding: 20px 20px 40px;">
                        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f7f7f7;">
                          <tr>
                            <td align="center" style="padding: 20px 0 0;">
                              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                                <tr>
                                  <td style="padding: 0 15px;"><a href="https://www.instagram.com/cultcreativeasia/" target="_blank"><img
                                    src="https://drive.google.com/uc?id=18U5OsbRLVFGBXpG3Tod3_E_V-CKCoPxn" alt="Instagram" width="28"></a></td>
                                  <td style="padding: 0 15px;"><a href="https://www.linkedin.com/company/cultcreativeapp/" target="_blank"><img
                                    src="https://drive.google.com/uc?id=1-OLY5OezbzS7m37xcfLNXvmJyoNhAtTL" alt="LinkedIn" width="28"></a></td>
                                  <td style="padding: 0 15px;"><a href="https://www.cultcreative.asia" target="_blank"><img
                                    src="https://drive.google.com/uc?id=1L5rZbPbK3zouf40Krj-CRtmMa94qc_sP" alt="Website" width="28"></a></td>
                                </tr>
                              </table>
                            </td>
                          </tr>
                          <tr>
                            <td align="center" style="padding: 10px 0 0;">
                              <a href="mailto:hello@cultcreative.asia" style="font-family: Arial, sans-serif; font-size: 14px; color: #333333; text-decoration: underline; font-weight:
                                  bold;">hello@cultcreative.asia</a>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </body>
        `,
    });
  } catch (error) {
    console.error('bdDraftCreated email failed:', error);
    throw error;
  }
};

// Shared shell so the three new campaign-brief emails stay consistent with the
// existing house style without duplicating the wrapper markup.
const briefEmailShell = (params: {
  headline: string;
  iconUrl?: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footerNote?: string;
}) => {
  const { headline, iconUrl, bodyHtml, ctaLabel, ctaUrl, footerNote } = params;
  return `
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <style type="text/css">
        @import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&display=swap');
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap');
      </style>
    </head>
    <body style="margin: 0; padding: 0; background-color: #f0f2f5; font-family: 'Inter', Arial, sans-serif;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f0f2f5;">
        <tr>
          <td align="center" style="padding: 20px 10px;">
            <table role="presentation" width="500" cellspacing="0" cellpadding="0" border="0" align="center" style="max-width: 400px; width: 100%; background-color: #ffffff; border-radius: 12px; overflow: hidden;">
              <tr><td style="padding: 30px 20px 10px 20px;"><img src="https://drive.google.com/uc?id=1wbwEJp2qX5Hb9iirUQJVCmdpq-fg34oE" alt="Cult Creative Logo" width="120"></td></tr>
              <tr><td style="padding: 10px 30px 20px 30px;"><h1 style="margin: 0; font-family: 'Instrument Serif', Georgia, serif; font-size: 32px; color: #000000; font-weight: 400; line-height: 36px;">${headline}</h1></td></tr>
              ${iconUrl ? `<tr><td align="center" style="padding: 10px 20px;"><img src="${iconUrl}" alt="" width="80" style="width: 80px; height: auto;"></td></tr>` : ''}
              <tr><td style="padding: 20px 20px;">${bodyHtml}</td></tr>
              ${
                ctaLabel && ctaUrl
                  ? `
              <tr>
                <td style="padding: 20px 20px;">
                  <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" width="100%">
                    <tr><td align="center" style="background-color: #1340FF; border-radius: 50px;">
                      <a href="${ctaUrl}" target="_blank" style="display: block; padding: 16px 20px; font-family: 'Inter', Arial, sans-serif; font-size: 16px; font-weight: bold; color: #ffffff; text-decoration: none; border-radius: 50px;">${ctaLabel}</a>
                    </td></tr>
                  </table>
                </td>
              </tr>`
                  : ''
              }
              ${footerNote ? `<tr><td style="padding: 20px 20px;"><p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 14px; color: #919191; line-height: 1.5;">${footerNote}</p></td></tr>` : ''}
            </table>
          </td>
        </tr>
      </table>
    </body>
  `;
};

export const briefSentToClient = async (payload: {
  to: string;
  clientName: string;
  brandName: string;
  link: string;
}) => {
  const { to, clientName, brandName, link } = payload;
  try {
    await transport.sendMail({
      from: user,
      to,
      subject: `[Cult Creative] Your campaign brief for ${brandName} is ready to review`,
      html: briefEmailShell({
        headline: 'Your campaign brief is ready',
        iconUrl: 'https://drive.google.com/uc?id=13c5VhONNva9BMQIwXzn7t8stQrnT0OvV',
        bodyHtml: `
          <p style="margin: 0 0 15px 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">Hi <strong>${clientName}</strong>,</p>
          <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">
            The Cult Creative team has prepared a campaign brief for <strong>${brandName}</strong>. Review the details, make any edits you'd like, and approve when ready.
          </p>`,
        ctaLabel: 'Review Brief',
        ctaUrl: link,
        footerNote: 'This link expires in 14 days.',
      }),
    });
  } catch (error) {
    console.error('briefSentToClient email failed:', error);
    throw error;
  }
};

export const briefApprovedByClient = async (payload: {
  to: string;
  bdName: string;
  brandName: string;
  briefId: string;
  clientName: string;
}) => {
  const { to, bdName, brandName, briefId, clientName } = payload;
  const url = `${process.env.BASE_EMAIL_URL}/dashboard/campaign/briefs/${briefId}`;
  try {
    await transport.sendMail({
      from: user,
      to,
      subject: `[Cult Creative] ${brandName} approved the brief`,
      html: briefEmailShell({
        headline: 'Brief approved',
        bodyHtml: `
          <p style="margin: 0 0 15px 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">Hey <strong>${bdName}</strong>,</p>
          <p style="margin: 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">
            <strong>${clientName || brandName}</strong> just approved the campaign brief for <strong>${brandName}</strong>. You can now hand it over to CS to activate.
          </p>`,
        ctaLabel: 'Open Brief',
        ctaUrl: url,
      }),
    });
  } catch (error) {
    console.error('briefApprovedByClient email failed:', error);
    throw error;
  }
};

export const briefHandedOver = async (payload: {
  to: string;
  csName: string;
  brandName: string;
  briefId: string;
  internalComments: string | null;
}) => {
  const { to, csName, brandName, briefId, internalComments } = payload;
  const url = `${process.env.BASE_EMAIL_URL}/dashboard/campaign/briefs/${briefId}`;
  try {
    await transport.sendMail({
      from: user,
      to,
      subject: `[Cult Creative] Brief handed over: ${brandName}`,
      html: briefEmailShell({
        headline: 'A brief was handed to you',
        bodyHtml: `
          <p style="margin: 0 0 15px 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">Hey <strong>${csName}</strong>,</p>
          <p style="margin: 0 0 15px 0; font-family: 'Inter', Arial, sans-serif; font-size: 16px; color: #000000; line-height: 1.5;">
            A campaign brief for <strong>${brandName}</strong> has been handed over to you for activation.
          </p>
          ${internalComments ? `<p style="margin: 0; padding: 12px; background:#f7f7f7; border-radius: 8px; font-family: 'Inter', Arial, sans-serif; font-size: 14px; color: #333333; line-height: 1.5;"><strong>Internal note:</strong><br>${internalComments}</p>` : ''}`,
        ctaLabel: 'Open Brief',
        ctaUrl: url,
      }),
    });
  } catch (error) {
    console.error('briefHandedOver email failed:', error);
    throw error;
  }
};
